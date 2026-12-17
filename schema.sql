-- MustrHQ — database schema
-- Import this into your MySQL database (phpMyAdmin > Import, or the CLI).
-- All datetimes are stored in UTC.

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

CREATE TABLE IF NOT EXISTS admins (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(60)  NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at    DATETIME     NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS brands (
  id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name      VARCHAR(80)  NOT NULL,
  is_active TINYINT(1)   NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS roles (
  id        INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name      VARCHAR(80)  NOT NULL,
  is_active TINYINT(1)   NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS staff (
  id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name            VARCHAR(100) NOT NULL,
  pin_hash        VARCHAR(255) NOT NULL,
  pin_enc         VARCHAR(255) DEFAULT NULL,   -- recoverable copy so an admin can look a PIN up
  hourly_rate     DECIMAL(8,2) NOT NULL DEFAULT 0.00,
  photo           VARCHAR(255) DEFAULT NULL,
  is_active       TINYINT(1)   NOT NULL DEFAULT 1,
  failed_attempts INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until    DATETIME     DEFAULT NULL,
  created_at      DATETIME     NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS staff_brands (
  staff_id INT UNSIGNED NOT NULL,
  brand_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (staff_id, brand_id),
  FOREIGN KEY (staff_id) REFERENCES staff(id)  ON DELETE CASCADE,
  FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS staff_roles (
  staff_id INT UNSIGNED NOT NULL,
  role_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (staff_id, role_id),
  FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE,
  FOREIGN KEY (role_id)  REFERENCES roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS time_entries (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  staff_id   INT UNSIGNED NOT NULL,
  brand_id   INT UNSIGNED DEFAULT NULL,
  clock_in   DATETIME     NOT NULL,          -- UTC
  clock_out  DATETIME     DEFAULT NULL,      -- UTC, NULL means still on shift
  note       VARCHAR(255) DEFAULT NULL,
  created_at DATETIME     NOT NULL,
  updated_at DATETIME     DEFAULT NULL,
  FOREIGN KEY (staff_id) REFERENCES staff(id)  ON DELETE CASCADE,
  FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE SET NULL,
  INDEX idx_staff_in (staff_id, clock_in),
  INDEX idx_open (staff_id, clock_out)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Recurring expected start per person per weekday (drives late / no-show).
-- dow: 1=Mon .. 7=Sun (matches PHP date('N')). Times are local (APP_TZ).
CREATE TABLE IF NOT EXISTS schedules (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  staff_id       INT UNSIGNED NOT NULL,
  dow            TINYINT      NOT NULL,
  expected_start TIME         NOT NULL,
  expected_end   TIME         DEFAULT NULL,
  UNIQUE KEY uq_staff_dow (staff_id, dow),
  FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Kiosk pairing codes. A tablet is paired to the kiosk with one of these codes.
-- A code can be tied to a brand, so that kiosk tags every clock-in with it.
CREATE TABLE IF NOT EXISTS kiosk_codes (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code         VARCHAR(40)  NOT NULL UNIQUE,
  label        VARCHAR(80)  NOT NULL,
  brand_id     INT UNSIGNED DEFAULT NULL,
  is_active    TINYINT(1)   NOT NULL DEFAULT 1,
  last_used_at DATETIME     DEFAULT NULL,
  created_at   DATETIME     NOT NULL,
  FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

SET FOREIGN_KEY_CHECKS = 1;

-- Starter data you can rename or delete later.
INSERT INTO brands (name) VALUES ('Brand One'), ('Brand Two');
INSERT INTO roles  (name) VALUES ('Cook'), ('Packer'), ('Cleaner');

-- Dated scheduling workspace. Additive migration, safe to apply repeatedly.
CREATE TABLE IF NOT EXISTS rota_areas (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL UNIQUE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_kitchens (
 brand_id INT UNSIGNED PRIMARY KEY, area_id INT UNSIGNED NOT NULL,
 FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE,
 FOREIGN KEY (area_id) REFERENCES rota_areas(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_accounts (
 admin_id INT UNSIGNED PRIMARY KEY, access_role VARCHAR(20) NOT NULL,
 FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_account_areas (
 admin_id INT UNSIGNED NOT NULL, area_id INT UNSIGNED NOT NULL, PRIMARY KEY(admin_id,area_id),
 FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE,
 FOREIGN KEY (area_id) REFERENCES rota_areas(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_account_kitchens (
 admin_id INT UNSIGNED NOT NULL, brand_id INT UNSIGNED NOT NULL, PRIMARY KEY(admin_id,brand_id),
 FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE,
 FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_weeks (
 brand_id INT UNSIGNED NOT NULL, week_start DATE NOT NULL, version INT NOT NULL DEFAULT 0,
 published_version INT DEFAULT NULL, published_at DATETIME DEFAULT NULL,
 PRIMARY KEY(brand_id,week_start), FOREIGN KEY (brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_shifts (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL, week_start DATE NOT NULL,
 staff_id INT UNSIGNED DEFAULT NULL, role_id INT UNSIGNED DEFAULT NULL,
 starts_at DATETIME NOT NULL, ends_at DATETIME NOT NULL, label VARCHAR(80) NOT NULL DEFAULT '',
 comments TEXT NOT NULL, segments MEDIUMTEXT NOT NULL, created_by INT UNSIGNED NOT NULL,
 updated_at DATETIME NOT NULL, INDEX rota_shift_window(staff_id,starts_at,ends_at),
 INDEX rota_shift_week(brand_id,week_start), FOREIGN KEY(brand_id) REFERENCES brands(id),
 FOREIGN KEY(staff_id) REFERENCES staff(id), FOREIGN KEY(role_id) REFERENCES roles(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_publications (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL, week_start DATE NOT NULL,
 version INT NOT NULL, payload MEDIUMTEXT NOT NULL, posted_by INT UNSIGNED NOT NULL, posted_at DATETIME NOT NULL,
 UNIQUE KEY rota_post(brand_id,week_start,version), FOREIGN KEY(brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_audit (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED DEFAULT NULL,
 actor_id INT UNSIGNED NOT NULL, action VARCHAR(60) NOT NULL, entity_id INT UNSIGNED DEFAULT NULL,
 before_data MEDIUMTEXT NOT NULL, after_data MEDIUMTEXT NOT NULL, created_at DATETIME NOT NULL,
 INDEX rota_audit_scope(brand_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_requests (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL, staff_id INT UNSIGNED NOT NULL,
 starts_on DATE NOT NULL, ends_on DATE NOT NULL, paycode VARCHAR(60) NOT NULL,
 reason VARCHAR(500) NOT NULL, status VARCHAR(24) NOT NULL DEFAULT 'submitted',
 version INT NOT NULL DEFAULT 0, updated_at DATETIME NOT NULL, FOREIGN KEY(brand_id) REFERENCES brands(id),
 FOREIGN KEY(staff_id) REFERENCES staff(id), INDEX rota_requests_staff(staff_id,starts_on,ends_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_availability (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL, staff_id INT UNSIGNED NOT NULL,
 starts_at DATETIME NOT NULL, ends_at DATETIME NOT NULL, kind VARCHAR(24) NOT NULL,
 FOREIGN KEY(brand_id) REFERENCES brands(id), FOREIGN KEY(staff_id) REFERENCES staff(id),
 INDEX rota_avail_staff(staff_id,starts_at,ends_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_templates (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL, name VARCHAR(80) NOT NULL,
 payload MEDIUMTEXT NOT NULL, FOREIGN KEY(brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_demand (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL, role_id INT UNSIGNED DEFAULT NULL,
 starts_at DATETIME NOT NULL, ends_at DATETIME NOT NULL, required_people INT NOT NULL,
 FOREIGN KEY(brand_id) REFERENCES brands(id), FOREIGN KEY(role_id) REFERENCES roles(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_forecasts (
 brand_id INT UNSIGNED NOT NULL, day DATE NOT NULL, forecast_sales DECIMAL(12,2) NOT NULL DEFAULT 0,
 actual_sales DECIMAL(12,2) NOT NULL DEFAULT 0, budget_hours DECIMAL(8,2) NOT NULL DEFAULT 0,
 forecast_hours DECIMAL(8,2) NOT NULL DEFAULT 0, budget_cost DECIMAL(12,2) NOT NULL DEFAULT 0,
 opens_at TIME DEFAULT NULL, closes_at TIME DEFAULT NULL, PRIMARY KEY(brand_id,day),
 FOREIGN KEY(brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_rules (
 brand_id INT UNSIGNED PRIMARY KEY, max_shift_minutes INT NOT NULL DEFAULT 960,
 min_rest_minutes INT NOT NULL DEFAULT 660, max_week_minutes INT NOT NULL DEFAULT 2880,
 FOREIGN KEY(brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Catalogue entries belong to a single kitchen. Existing postings are never rewritten.
CREATE TABLE IF NOT EXISTS rota_pay_codes (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL,
 short_name VARCHAR(16) NOT NULL, name VARCHAR(80) NOT NULL, paid TINYINT(1) NOT NULL,
 UNIQUE KEY rota_code_name(brand_id,short_name), FOREIGN KEY(brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_profiles (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, brand_id INT UNSIGNED NOT NULL, name VARCHAR(100) NOT NULL,
 UNIQUE KEY rota_profile_name(brand_id,name), FOREIGN KEY(brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_staff_profiles (
 profile_id INT UNSIGNED NOT NULL, staff_id INT UNSIGNED NOT NULL, valid_from DATE NOT NULL, valid_until DATE DEFAULT NULL,
 active TINYINT(1) NOT NULL DEFAULT 1, revision INT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(profile_id,staff_id), FOREIGN KEY(profile_id) REFERENCES rota_profiles(id),
 FOREIGN KEY(staff_id) REFERENCES staff(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rota_hourly_sales (
 brand_id INT UNSIGNED NOT NULL, day DATE NOT NULL, amounts TEXT NOT NULL,
 PRIMARY KEY(brand_id,day), FOREIGN KEY(brand_id) REFERENCES brands(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Each owner has a separate manager identity for report sign-off.
CREATE TABLE IF NOT EXISTS report_managers (
  admin_id INT UNSIGNED NOT NULL PRIMARY KEY,
  display_name VARCHAR(90) NOT NULL DEFAULT '',
  signature MEDIUMTEXT NOT NULL,
  include_signature TINYINT(1) NOT NULL DEFAULT 0,
  FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
