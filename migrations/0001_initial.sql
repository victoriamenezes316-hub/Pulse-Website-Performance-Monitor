CREATE TABLE IF NOT EXISTS checks (
  target TEXT NOT NULL, ts INTEGER NOT NULL, status INTEGER NOT NULL,
  ms INTEGER NOT NULL, PRIMARY KEY(target, ts)
);
CREATE INDEX IF NOT EXISTS expiry ON checks(ts);
CREATE TABLE IF NOT EXISTS websites (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
 created_at INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, interval_seconds INTEGER NOT NULL DEFAULT 60 CHECK(interval_seconds IN (60,300))
);

CREATE TABLE IF NOT EXISTS incidents (
 id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL,
 started_at INTEGER NOT NULL, ended_at INTEGER, first_status INTEGER NOT NULL,
 last_status INTEGER NOT NULL, failed_checks INTEGER NOT NULL DEFAULT 1,
 end_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_incident ON incidents(target) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS incident_start ON incidents(started_at DESC);
-- Store incidents atomically alongside each reading. Ignore late historical samples.
CREATE TRIGGER IF NOT EXISTS track_incident AFTER INSERT ON checks
WHEN NOT EXISTS (SELECT 1 FROM checks WHERE target=NEW.target AND ts>NEW.ts)
BEGIN
 UPDATE incidents SET last_status=NEW.status, failed_checks=failed_checks+1
 WHERE target=NEW.target AND ended_at IS NULL AND (NEW.status<200 OR NEW.status>=300);
 INSERT INTO incidents(target,started_at,first_status,last_status)
 SELECT NEW.target,NEW.ts,NEW.status,NEW.status
 WHERE (NEW.status<200 OR NEW.status>=300)
 AND NOT EXISTS (SELECT 1 FROM incidents WHERE target=NEW.target AND ended_at IS NULL);
 UPDATE incidents SET ended_at=NEW.ts, end_reason='recovered'
 WHERE target=NEW.target AND ended_at IS NULL AND NEW.status>=200 AND NEW.status<300;
END;
CREATE TRIGGER IF NOT EXISTS close_paused_incident AFTER UPDATE OF active ON websites
WHEN OLD.active=1 AND NEW.active=0
BEGIN
 UPDATE incidents SET ended_at=MAX(started_at,CAST(strftime('%s','now') AS INTEGER)*1000),end_reason='paused'
 WHERE target=NEW.url AND ended_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS close_removed_incident AFTER DELETE ON websites
BEGIN
 UPDATE incidents SET ended_at=MAX(started_at,CAST(strftime('%s','now') AS INTEGER)*1000),end_reason='removed'
 WHERE target=OLD.url AND ended_at IS NULL;
END;
CREATE TABLE IF NOT EXISTS check_leases (
 target TEXT PRIMARY KEY, expires_at INTEGER NOT NULL
);
