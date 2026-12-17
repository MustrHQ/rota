"""CLI-only integration check of auth, CSRF and legacy route restrictions.
Run after workforce.php tests, in the disposable CI database only.
"""
import http.cookiejar
import json
import os
from pathlib import Path
import re
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

root = Path(__file__).resolve().parents[1]
db = os.environ.get('ROTA_TEST_DB', '')
if not db.startswith('rota_test'):
    raise RuntimeError('Disposable rota_test database required')
config = root / 'config.php'
original = config.read_bytes()
def php_quote(s):
    return "'" + s.replace('\\', '\\\\').replace("'", "\\'") + "'"
values = {'DB_HOST': os.environ.get('ROTA_TEST_HOST', '127.0.0.1'), 'DB_NAME': db,
          'DB_USER': os.environ.get('ROTA_TEST_USER', 'root'), 'DB_PASS': os.environ.get('ROTA_TEST_PASS', ''),
          'APP_NAME': 'Test Rota', 'APP_TZ': 'Europe/London', 'CURRENCY': '£', 'SESSION_NAME': 'rota_test_session',
          'GRACE_MINUTES': '10', 'NOSHOW_AFTER_MINUTES': '60'}
config.write_text('<?php\n' + '\n'.join('define(' + php_quote(k) + ',' + php_quote(v) + ');' for k, v in values.items()))
log = open(root / 'tests-http.log', 'wb')
server = subprocess.Popen(['php', '-S', '127.0.0.1:8093'], cwd=root, stdout=log, stderr=log)
base = 'http://127.0.0.1:8093/admin/'
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def request(path, data=None, content_type=None):
    req = urllib.request.Request(base + path, data=data, headers={'Content-Type': content_type} if content_type else {})
    try:
        with opener.open(req) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()
try:
    subprocess.run(["php", "tests/reports.php"], cwd=root, check=True)
    for _ in range(50):
        try:
            status, page = request('login.php')
            break
        except urllib.error.URLError:
            time.sleep(.1)
    else:
        raise RuntimeError('Test HTTP server did not start')
    csrf = re.search(r'name="csrf" value="([^"]+)"', page).group(1)
    status, page = request('login.php', urllib.parse.urlencode({'csrf': csrf, 'username': 'kitchen', 'password': 'Test-password-37'}).encode(), 'application/x-www-form-urlencoded')
    assert status == 200 and 'Area scheduling' in page
    for path in ['staff.php', 'admins.php', 'timesheets.php', 'reports.php', 'update.php', 'workforce-access.php', 'schedules.php?export=csv']:
        assert request(path)[0] == 403, path + ' must be owner-only'
    status, boot = request('workforce_api.php?action=bootstrap')
    assert status == 200 and json.loads(boot)['role'] == 'kitchen_manager'
    assert request('workforce_api.php?brand_id=2&week=2026-12-14')[0] == 403
    assert request('workforce_api.php', json.dumps({'action': 'publish', 'brand_id': 1, 'week': '2026-12-14', 'version': 0}).encode(), 'application/json')[0] == 403
    assert request('workforce_api.php?brand_id=1&week=2026-12-14')[0] == 200
    assert request('workforce_api.php?action=suggest&brand_id=2&week=2027-02-22&version=2')[0] == 403
    assert request('workforce_api.php?action=absence_calendar&brand_id=2&month=2027-02')[0] == 403
    assert request('workforce_api.php?action=suggest&brand_id=1&week=2027-02-22&version=1')[0] == 409
    status, plan = request('workforce_api.php?action=suggest&brand_id=1&week=2027-02-22&version=2&mode=demand')
    assert status == 200 and len(json.loads(plan)['proposals']) == 2
    print('PASS HTTP workflows: login redirect, seven owner-only routes, role scope, cross-area denial, missing CSRF rejection')
    for path in ['reports.php?export=csv','reports.php?staff=1&export=pdf']:
        assert request(path)[0] == 403
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def post_form(path, **values):
        return request(path, urllib.parse.urlencode(values).encode(), 'application/x-www-form-urlencoded')
    def token(page):
        return re.search(r'name="csrf" value="([^"]+)"', page).group(1)
    status, page = post_form('login.php', csrf=token(request('login.php')[1]), username='owner', password='Test-password-37')
    assert status == 200 and 'Manage timecards' in page, ('Owner dashboard', status)
    url = 'reports.php?from=2026-12-14&to=2026-12-14'
    status, page = request(url)
    assert status == 200 and 'Team total' in page and '£112.00' in page
    assert post_form(url, manager='Unauthorized', strokes='[]')[0] == 400
    assert request('reports.php?staff=999999&export=pdf')[0] == 400
    assert request('reports.php?from=2026-12-14&to=2026-12-12&export=csv')[0] == 400
    status, page = post_form(url, csrf=token(page), manager='Demo & Co', strokes='[]')
    assert status == 200 and 'Demo &amp; Co' in page
    assert 'Week total' in request(url+'&staff=1')[1]
    assert '112.00' in request(url+'&staff=1&export=csv')[1]
    for suffix in ['', '&staff=1']:
        with opener.open(base+url+suffix+'&export=pdf') as response:
            assert response.headers.get_content_type() == 'application/pdf'
            pdf = response.read()
            assert pdf.startswith(b'%PDF-1.4') and pdf.endswith(b'%%EOF\n')
            assert pdf.count(b'/Type /Page ') == 1 and b'Demo & Co'.hex().encode() in pdf and b'112.00'.hex().encode() in pdf
    post_form(url, csrf=token(page), manager='测试', strokes='[]')
    page = request(url+'&export=pdf')[1]
    assert 'data-autoprint="1"' in page and '测试' in page
    post_form(url, csrf=token(page), manager='', strokes='[]')
    print('PASS HTTP reports: owner-only access, CSRF, date validation, manager, team/staff totals and Unicode print')
    if os.environ.get("ROTA_BROWSER_TEST") == "1":
        subprocess.run(["node", "tests/workforce-browser.cjs"], cwd=root, check=True, timeout=90)
finally:
    server.terminate()
    server.wait(timeout=10)
    config.write_bytes(original)
    log.close()
