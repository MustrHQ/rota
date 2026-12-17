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
          'APP_NAME': 'Test Rota', 'APP_TZ': 'Europe/London', 'CURRENCY': '£', 'SESSION_NAME': 'rota_test_session'}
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
    if os.environ.get("ROTA_BROWSER_TEST") == "1":
        subprocess.run(["node", "tests/workforce-browser.cjs"], cwd=root, check=True, timeout=90)
finally:
    server.terminate()
    server.wait(timeout=10)
    config.write_bytes(original)
    log.close()
