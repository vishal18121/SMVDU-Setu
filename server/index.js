// â”€â”€â”€ SMVDU Setu â€” API Server â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Mounted by expressApiPlugin() in vite.config.ts at /api.
// All routes here are relative â€” /auth/student â†’ /api/auth/student in browser.
//
// Security: bcrypt, JWT HttpOnly cookies (30 min), rate limiting (5/15 min),
//           parameterized queries, input sanitization, login_logs audit trail.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

import express      from 'express';
import { createHash } from 'node:crypto';
import cors         from 'cors';
import pg           from 'pg';
import bcrypt       from 'bcryptjs';
import jwt          from 'jsonwebtoken';
import rateLimit    from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import { readDatabaseSslOption } from './databaseSsl.js';
import { registerPanelManagementRoutes, registerProjectPanelBatchRoutes } from './panelManagement.js';
import { registerProjectMentorRoutes } from './projectMentorAllocation.js';
import { registerBestProjectRoutes } from './bestProjects.js';
import { registerProjectScheduleRoutes } from './projectSchedule.js';
import { closeSubmissionWindow, insertCoordinatorPublicationNotice, registerProjectFormPublicationRoutes } from './projectFormPublication.js';
import {
  acquireProjectForm1EligibilityLock,
  projectPanelBatchExists,
  getProjectPanelBatchSummary,
} from './projectForm1Eligibility.js';
import { createConfiguredCertificateStorage, CertificateValidationError, MAX_CERTIFICATE_SIZE } from './certificateStorage.js';
import {
  acceptCertificateUploadAttempt,
  createCertificateUploadAdmission,
  createStudentCertificateUploadLimiter,
  DEFAULT_CERTIFICATE_UPLOAD_MAX_QUEUE,
  DEFAULT_CERTIFICATE_UPLOAD_QUEUE_TIMEOUT_MS,
  readNonNegativeIntegerSetting,
  readPositiveIntegerSetting,
  refundCertificateUploadAttempt,
  releaseCertificateUploadAdmission,
} from './certificateUploadAdmission.js';
import {
  createCertificateStorageCapacity,
  createCertificateStorageCapacityMiddleware,
  readCertificateCapacitySettings,
} from './certificateStorageCapacity.js';
import {
  activeInternshipCoordinatorAssignmentQuery,
  coordinatorInternshipSubmissionsQuery,
} from './internshipSubmissionsQuery.js';
import {
  internshipAttendanceHeaders,
  internshipMarksheetHeaders,
  projectAttendanceHeaders,
  projectMarksheetHeaders,
  projectMemberCell,
  toCsv,
} from './coordinatorCsv.js';

const { Pool } = pg;

// â”€â”€â”€ Config â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set in the environment.`);
  return value;
}

const JWT_SECRET  = requiredEnv('JWT_SECRET');
const JWT_EXPIRES = process.env.JWT_EXPIRES || '30m';
const DB_NAME     = requiredEnv('DB_NAME');
const certificateStorage = createConfiguredCertificateStorage(process.env);
const certificateStorageCapacity = createCertificateStorageCapacity({
  storage: certificateStorage,
  settings: readCertificateCapacitySettings(),
});
// start() is NOT called here â€” it is deferred to explicit server startup
// (or test setup) so that test imports do not launch background timers.
// Call certificateStorageCapacity.start() after the express app is configured.
const certificateUploadAdmissionMiddleware = createCertificateUploadAdmission({
  maxConcurrent: readPositiveIntegerSetting('SMVDU_CERTIFICATE_UPLOAD_MAX_CONCURRENT', 3),
  maxQueueLength: readNonNegativeIntegerSetting('SMVDU_CERTIFICATE_UPLOAD_MAX_QUEUE', DEFAULT_CERTIFICATE_UPLOAD_MAX_QUEUE),
  queueTimeoutMs: readPositiveIntegerSetting('SMVDU_CERTIFICATE_UPLOAD_QUEUE_TIMEOUT_MS', DEFAULT_CERTIFICATE_UPLOAD_QUEUE_TIMEOUT_MS),
  retryAfterSeconds: 5,
  onRejected: () => certificateStorageCapacity.recordRejection('concurrent'),
});
const certificateUploadQuotaLimit = readPositiveIntegerSetting('SMVDU_CERTIFICATE_UPLOAD_RATE_LIMIT', 5);
const studentCertificateUploadLimiter = createStudentCertificateUploadLimiter({
  limit: certificateUploadQuotaLimit,
  abuseLimit: readPositiveIntegerSetting('SMVDU_CERTIFICATE_UPLOAD_ATTEMPT_LIMIT', certificateUploadQuotaLimit * 10),
  windowMs: readPositiveIntegerSetting('SMVDU_CERTIFICATE_UPLOAD_RATE_WINDOW_MS', 15 * 60 * 1000),
  onRejected: () => certificateStorageCapacity.recordRejection('rateLimit'),
});

const certificateStorageCapacityAdmission = createCertificateStorageCapacityMiddleware({
  capacity: certificateStorageCapacity,
  // Storage-capacity rejections are server-side failures: give the student's
  // attempt allowance back as well as the concurrency slot.
  releaseAdmission: req => {
    refundCertificateUploadAttempt(req);
    return releaseCertificateUploadAdmission(req);
  },
});

function certificateCleanupContext(req, operation, reference, error) {
  return {
    operation,
    reference: typeof reference === 'string' ? reference : undefined,
    code: typeof error?.code === 'string' ? error.code : error?.name,
    entryNumber: typeof req?.user?.entryNumber === 'string' ? req.user.entryNumber : undefined,
  };
}

async function finishCertificateStorageReservation(req, options) {
  const reservation = req.certificateStorageReservation;
  if (!reservation) return;
  const finished = await certificateStorageCapacity.finish(reservation, options);
  // A reservation finished while the process is shutting down is not a cleanup
  // failure: the files were already removed and the reservation is in-memory.
  if (!finished && !certificateStorageCapacity.isShuttingDown())
    certificateStorageCapacity.recordCleanupFailure(certificateCleanupContext(req, 'finish_reservation'));
}

// â”€â”€â”€ DB pool â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const databaseSsl = readDatabaseSslOption();
console.log('[DB TLS DIAGNOSTIC]', {
  dbSslConfigured: Boolean(databaseSsl),
  rejectUnauthorized: databaseSsl?.rejectUnauthorized,
  pgSslMode: process.env.PGSSLMODE ?? '(unset)',
  hostConfigured: Boolean(process.env.DB_HOST),
});
const pool = new Pool({
  host:                    requiredEnv('DB_HOST'),
  port:                    Number(requiredEnv('DB_PORT')),
  database:                DB_NAME,
  user:                    requiredEnv('DB_USER'),
  password:                requiredEnv('DB_PASSWORD'),
  connectionTimeoutMillis: 5000,
  ...(databaseSsl ? { ssl: databaseSsl } : {}),
});

pool.connect()
  .then(c => { console.log(`\n[DB] âœ“ Connected to ${DB_NAME}`); c.release(); })
  .catch(e => console.error('\n[DB] âœ— Connection failed:', e.message));

// â”€â”€â”€ Login audit log â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Inserts a row into public.login_logs.
// Expected DDL (run once against the DB):
//   CREATE TABLE IF NOT EXISTS public.login_logs (
//     id         BIGSERIAL PRIMARY KEY,
//     user_type  VARCHAR(20)  NOT NULL,   -- 'student' | 'professor'
//     identifier VARCHAR(150) NOT NULL,   -- entry_number, email, or professor_id
//     status     VARCHAR(10)  NOT NULL,   -- 'success' | 'failure'
//     reason     TEXT,                    -- NULL on success; e.g. 'invalid password'
//     timestamp  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );
async function writeLog(userType, identifier, status, reason = null) {
  try {
    await pool.query(
      `INSERT INTO public.login_logs (user_type, identifier, status, reason)
       VALUES ($1, $2, $3, $4)`,
      [userType, identifier, status, reason],
    );
  } catch (err) {
    // Never let a logging failure break the auth flow â€” just warn
    console.warn(`[LOGIN_LOG] Failed to write log: ${err.message}`);
  }
}

// â”€â”€â”€ Helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function sanitize(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = typeof v === 'string' ? v.trim().replace(/\0/g, '') : v;
  }
  return out;
}

const DEFAULT_SESSION_LIFETIME_MS = 30 * 60 * 1000;

// Parses a JWT-style duration ("45s", "30m", "1h", "2d", or bare seconds) to milliseconds.
function parseLifetimeMs(value) {
  const match = /^\s*(\d+)\s*([smhd]?)\s*$/i.exec(String(value ?? ''));
  if (!match) return DEFAULT_SESSION_LIFETIME_MS;
  const unitMs = { '': 1000, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  const ms = Number(match[1]) * unitMs[match[2].toLowerCase()];
  return ms > 0 ? ms : DEFAULT_SESSION_LIFETIME_MS;
}

const SESSION_LIFETIME_MS = parseLifetimeMs(JWT_EXPIRES);

function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES });
}

function setAuthCookie(res, token) {
  res.cookie('smvdu_token', token, {
    httpOnly: true,
    sameSite: 'strict',
    secure:   process.env.NODE_ENV === 'production',
    maxAge:   SESSION_LIFETIME_MS,
  });
}

function requireAuth(req, res, next) {
  const token = req.cookies?.smvdu_token;
  if (!token) return res.status(401).json({ error: 'Not authenticated.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    // Sliding session: reissue once less than half the lifetime remains.
    if (req.user.exp * 1000 - Date.now() < SESSION_LIFETIME_MS / 2) {
      // Renewal is best-effort: a failure here must not reject a valid session.
      try {
        const { iat, exp, ...claims } = req.user;
        setAuthCookie(res, signToken(claims));
      } catch (renewError) {
        console.warn(`[AUTH] Session renewal failed: ${renewError.message}`);
      }
    }
    next();
  } catch {
    res.clearCookie('smvdu_token');
    return res.status(401).json({ error: 'Session expired. Please log in again.' });
  }
}

async function notifyStudentCohort(client, {
  school,
  sessionYear,
  notificationType,
  title,
  message,
  relatedRole,
  senderProfessorId,
  eventKey,
}) {
  const { rowCount } = await client.query(
    `INSERT INTO public.notifications
       (recipient_student_entry_number, notification_type, title, message,
        related_role, sender_professor_id, event_key)
     SELECT student.entry_number, $1, $2, $3, $4, $5, $6
       FROM public.student_login student
      WHERE student.school = $7 AND student.year = $8
     ON CONFLICT (recipient_student_entry_number, event_key)
       WHERE recipient_student_entry_number IS NOT NULL
         AND event_key IS NOT NULL
       DO NOTHING`,
    [
      notificationType,
      title,
      message,
      relatedRole,
      senderProfessorId,
      eventKey,
      school,
      Number(sessionYear),
    ],
  );
  return rowCount;
}

async function findCoordinatorAssignmentConflict(client, { school, professorId, roleCode, sessionYear }) {
  const { rows } = await client.query(
    `SELECT professor_id, role_code, school, session_year
       FROM public.professor_role_assignments
      WHERE role_code IN ('INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR')
        AND is_active = TRUE
        AND (professor_id = $3 OR (school = $1 AND session_year::text = $2))
      FOR UPDATE`,
    [school, sessionYear, professorId],
  );

  if (rows.some(row =>
    row.role_code === roleCode
    && row.school === school
    && String(row.session_year) === sessionYear
  )) return 'year_occupied';
  if (rows.some(row => row.professor_id === professorId)) return 'professor_already_coordinator';
  return null;
}

// â”€â”€â”€ RBAC middleware â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function requireRole(role) {
  return (req, res, next) => {
    if (req.user?.roles?.includes(role)) return next();
    res.status(403).json({ error: `Forbidden: requires role ${role}.` });
  };
}

function requireHodIdentity(req, res, next) {
  const professorId = typeof req.user?.professorId === 'string' ? req.user.professorId.trim() : '';
  const school = typeof req.user?.school === 'string' ? req.user.school.trim() : '';
  if (!professorId || !school)
    return res.status(403).json({ error: 'Authenticated HOD identity is incomplete.' });
  req.user.professorId = professorId;
  req.user.school = school;
  return next();
}

async function requireHodSchoolAssignment(req, res, next) {
  try {
    const { rows } = await pool.query(
      `SELECT 1
         FROM public.professor_role_assignments
        WHERE professor_id = $1
          AND role_code = 'HOD'
          AND is_active = TRUE
          AND school = $2
        LIMIT 1`,
      [req.user.professorId, req.user.school],
    );
    if (!rows.length)
      return res.status(403).json({ error: 'An active HOD assignment for this school is required.' });
    return next();
  } catch (err) {
    console.error('[HOD authorization] Assignment lookup failed:', err.message);
    return res.status(500).json({ error: 'Unable to verify HOD assignment.' });
  }
}

function requireStudent(req, res, next) {
  if (req.user?.role === 'student' && req.user?.entryNumber) return next();
  res.status(403).json({ error: 'Only authenticated students can access this resource.' });
}

function requireStudentEntryNumber(req, res, next) {
  const entryNumber = typeof req.user?.entryNumber === 'string' ? req.user.entryNumber.trim() : '';
  if (req.user?.role !== 'student' || !entryNumber)
    return res.status(403).json({ error: 'A valid authenticated student identity is required.' });
  req.authenticatedStudentEntryNumber = entryNumber;
  return next();
}

function requireStudentIdentity(req, res, next) {
  const identityClaims = [
    req.user?.entryNumber,
    req.user?.name,
    req.user?.email,
  ];
  if (identityClaims.every(value => typeof value === 'string' && value.trim())) return next();
  return res.status(403).json({ error: 'Authenticated student identity is incomplete.' });
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (req.user?.permissions?.includes(permission)) return next();
    res.status(403).json({ error: `Forbidden: requires permission ${permission}.` });
  };
}

function requireActiveRole(role) {
  return async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT 1
           FROM public.professor_role_assignments
          WHERE professor_id = $1 AND role_code = $2 AND is_active = TRUE
          LIMIT 1`,
        [req.user?.professorId, role],
      );
      if (!rows.length)
        return res.status(403).json({ error: `Forbidden: requires an active ${role} assignment.` });
      next();
    } catch (err) {
      console.error(`[AUTH] Failed to verify active ${role} assignment:`, err.message);
      res.status(500).json({ error: 'Unable to verify coordinator access.' });
    }
  };
}

const activeProjectCoordinatorWindowAssignmentQuery = `SELECT 1
       FROM public.professor_role_assignments
      WHERE professor_id = $1
        AND school = $2
        AND role_code = 'PROJECT_COORDINATOR'
        AND is_active = TRUE
        AND (session_year IS NULL OR session_year::text = $3)
      LIMIT 1`;

function parseCoordinatorWindowYear(value) {
  if (typeof value !== 'string' || !/^\d{4}$/.test(value)) return null;
  const year = Number(value);
  return year >= 1900 && year <= 2200 ? year : null;
}

async function authorizeCoordinatorWindow(req, res, { role, permission, yearValue }) {
  const user = req.user;
  const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
  const school = typeof user?.school === 'string' ? user.school.trim() : '';
  if (user?.role !== 'professor' || !professorId || !school ||
      !Array.isArray(user.roles) || !user.roles.includes(role) ||
      !Array.isArray(user.permissions) || !user.permissions.includes(permission)) {
    res.status(403).json({ error: `Only an authorized ${role.replace(/_/g, ' ').toLowerCase()} can create this submission window.` });
    return false;
  }

  const year = parseCoordinatorWindowYear(yearValue);
  if (year === null) {
    res.status(400).json({ error: 'A valid four-digit academic year is required.' });
    return false;
  }

  try {
    const assignmentQuery = role === 'INTERNSHIP_COORDINATOR'
      ? activeInternshipCoordinatorAssignmentQuery
      : activeProjectCoordinatorWindowAssignmentQuery;
    const { rows } = await pool.query(assignmentQuery, [professorId, school, year]);
    if (!rows.length) {
      res.status(403).json({ error: `An active ${role.replace(/_/g, ' ').toLowerCase()} assignment for this school and year is required.` });
      return false;
    }
    req.coordinatorWindow = { professorId, school, role, year };
    return true;
  } catch (err) {
    console.error(`[AUTH] Failed to verify active ${role} assignment for submission window:`, err.message);
    res.status(500).json({ error: 'Unable to verify coordinator access.' });
    return false;
  }
}

function requireCoordinatorWindowAssignment(role, permission, getYear) {
  return async (req, res, next) => {
    const authorized = await authorizeCoordinatorWindow(req, res, {
      role,
      permission,
      yearValue: getYear(req),
    });
    if (authorized) return next();
  };
}

function requireInternshipCoordinatorIdentity(req, res, next) {
  const user = req.user;
  const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
  const school = typeof user?.school === 'string' ? user.school.trim() : '';
  if (user?.role !== 'professor' ||
      !professorId ||
      !school ||
      !Array.isArray(user.roles) || !user.roles.includes('INTERNSHIP_COORDINATOR') ||
      !Array.isArray(user.permissions) || !user.permissions.includes('MANAGE_INTERNSHIP_SUBMISSIONS')) {
    return res.status(403).json({ error: 'Only authorized internship coordinators can access these submissions.' });
  }
  req.internshipCoordinatorIdentity = { professorId, school };
  return next();
}

function requireInternshipCertificateAccess(req, res, next) {
  const user = req.user;
  if (user?.role === 'student') {
    const entryNumber = typeof user.entryNumber === 'string' ? user.entryNumber.trim() : '';
    if (!entryNumber)
      return res.status(403).json({ error: 'Authenticated student identity is incomplete.' });
    req.certificateAccess = { role: 'student', entryNumber };
    return next();
  }
  if (user?.role === 'professor') {
    return requireInternshipCoordinatorIdentity(req, res, () => {
      req.certificateAccess = {
        role: 'coordinator',
        ...req.internshipCoordinatorIdentity,
      };
      return next();
    });
  }
  return res.status(403).json({ error: 'Only the owning student or an authorized internship coordinator can access this certificate.' });
}

function requireCertificateSubmissionId(req, res, next) {
  const submissionId = parseStrictPositiveInteger(req.params?.submissionId);
  if (submissionId === null)
    return res.status(400).json({ error: 'A valid submission ID is required.' });
  req.certificateSubmissionId = submissionId;
  return next();
}

function requireInternshipSubmissionYear(req, res, next) {
  const requestedYear = req.query?.year;
  const year = requestedYear === undefined
    ? new Date().getFullYear()
    : typeof requestedYear === 'string' && /^\d{4}$/.test(requestedYear)
      ? parseStrictPositiveInteger(requestedYear)
      : null;
  if (year === null)
    return res.status(400).json({ error: 'year must be a valid four-digit academic year.' });
  req.internshipSubmissionYear = year;
  return next();
}

function requireActiveInternshipCoordinatorAssignment(req, res, next) {
  const { professorId, school } = req.internshipCoordinatorIdentity;
  return pool.query(
    activeInternshipCoordinatorAssignmentQuery,
    [professorId, school, req.internshipSubmissionYear],
  ).then(({ rows }) => {
    if (!rows.length)
      return res.status(403).json({ error: 'Forbidden: requires an active Internship Coordinator assignment for this school and year.' });
    return next();
  }).catch(err => {
    console.error('[AUTH] Failed to verify active INTERNSHIP_COORDINATOR assignment:', err.message);
    return res.status(500).json({ error: 'Unable to verify coordinator access.' });
  });
}

function requireStudentSchool(req, res, next) {
  if (typeof req.user?.school === 'string' && req.user.school.trim()) return next();
  return res.status(403).json({ error: 'Authenticated student school is required.' });
}

function requireProjectCoordinatorIdentity(req, res, next) {
  const user = req.user;
  const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
  const school = typeof user?.school === 'string' ? user.school.trim() : '';
  if (user?.role !== 'professor' ||
      !professorId ||
      !school ||
      !Array.isArray(user.roles) || !user.roles.includes('PROJECT_COORDINATOR') ||
      user.roles.includes('HOD')) {
    return res.status(403).json({ error: 'Only project coordinators can access these submissions.' });
  }
  req.projectCoordinatorIdentity = { professorId, school };
  return next();
}

function requireProjectArchiveYear(req, res, next) {
  const year = req.query?.year;
  if (typeof year !== 'string' || !/^\d{4}$/.test(year))
    return res.status(400).json({ error: 'year must be a valid four-digit academic year.' });
  req.projectArchiveYear = year;
  return next();
}

function requireProjectScheduleYear(req, res, next) {
  const year = req.body?.year;
  if (typeof year !== 'string' || !/^\d{4}$/.test(year))
    return res.status(400).json({ error: 'year must be a valid four-digit academic year.' });
  req.projectArchiveYear = year;
  return next();
}

function requireProjectForm1SubmissionsYear(req, res, next) {
  // Preserve the legacy omitted-year default while rejecting any supplied
  // value that is not exactly a four-digit academic year.
  const requestedYear = req.query?.year;
  const year = requestedYear === undefined ? String(new Date().getFullYear()) : requestedYear;
  if (typeof year !== 'string' || !/^\d{4}$/.test(year))
    return res.status(400).json({ error: 'year must be a valid four-digit academic year.' });
  req.projectArchiveYear = year;
  return next();
}

function requireActiveProjectCoordinatorAssignment(req, res, next) {
  return pool.query(
    `SELECT 1
       FROM public.professor_role_assignments
      WHERE professor_id = $1
        AND school = $2
        AND role_code = 'PROJECT_COORDINATOR'
        AND is_active = TRUE
        AND (session_year IS NULL OR session_year::text = $3)
      LIMIT 1`,
    [req.projectCoordinatorIdentity.professorId, req.projectCoordinatorIdentity.school, req.projectArchiveYear],
  ).then(({ rows }) => {
    if (!rows.length)
      return res.status(403).json({ error: 'An active Project Coordinator assignment is required for this school and year.' });
    return next();
  }).catch(err => {
    console.error('[AUTH] Failed to verify active PROJECT_COORDINATOR assignment:', err.message);
    return res.status(500).json({ error: 'Unable to verify coordinator access.' });
  });
}

function firstProjectArchiveValue(record, keys) {
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return null;
}

function projectArchiveEntryNumbers(record) {
  const currentMembers = ['entry_number', 'member1_entry', 'member2_entry', 'member3_entry']
    .map(key => record[key])
    .filter(value => value !== undefined && value !== null && value !== '')
    .map(String);
  const value = firstProjectArchiveValue(record, [
    'entry_numbers', 'student_entry_numbers', 'student_entries', 'members',
  ]);
  let legacyMembers = [];
  if (Array.isArray(value)) {
    legacyMembers = value.map(item => typeof item === 'object' && item !== null
      ? firstProjectArchiveValue(item, ['entry_number', 'entryNumber', 'id'])
      : item).filter(Boolean).map(String);
  } else if (value && typeof value === 'object') {
    legacyMembers = Object.values(value).filter(Boolean).map(String);
  } else if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) legacyMembers = parsed.filter(Boolean).map(String);
    } catch { /* Treat non-JSON values as delimited entry numbers. */ }
    if (!legacyMembers.length) legacyMembers = value.split(/[,;\n]/).map(item => item.trim()).filter(Boolean);
  }
  const additionalMembers = Object.entries(record)
    .filter(([key, item]) => /^(member|student).*entry|^entry_number_\d+$/i.test(key) && item)
    .map(([, item]) => String(item));
  return [...new Set([...currentMembers, ...legacyMembers, ...additionalMembers])];
}

function normalizeProjectArchiveRows(rows) {
  const data = rows.map(({ record }, index) => {
    const yearValue = firstProjectArchiveValue(record, ['academic_session', 'session_year', 'year', 'academic_year']);
    const year = Number.parseInt(String(yearValue ?? ''), 10);
    return {
      sno: index + 1,
      title: firstProjectArchiveValue(record, ['project_title', 'title_of_project', 'title']) ?? '',
      year: Number.isFinite(year) ? year : null,
      entryNumbers: projectArchiveEntryNumbers(record),
      description: firstProjectArchiveValue(record, ['description_in_details', 'description', 'project_description', 'short_description']) ?? '',
      mentor: firstProjectArchiveValue(record, ['mentor_faculty', 'mentor_name', 'project_mentor', 'guide_name', 'faculty_guide', 'faculty_name']) ?? '',
      studentName: firstProjectArchiveValue(record, ['name', 'student_name']),
      teamName: firstProjectArchiveValue(record, ['team_name', 'group_id']),
      projectArea: firstProjectArchiveValue(record, ['project_area']),
      domain: firstProjectArchiveValue(record, ['domain']),
      subdomain: firstProjectArchiveValue(record, ['subdomain']),
      school: firstProjectArchiveValue(record, ['school', 'school_name']),
      createdAt: firstProjectArchiveValue(record, ['submitted_at', 'created_at']),
    };
  }).filter(project => project.year && project.title)
    .sort((left, right) => right.year - left.year);

  const years = [...new Set(data.map(project => project.year))].sort((left, right) => right - left);
  data.forEach((project, index) => {
    project.sno = data.slice(0, index).filter(previous => previous.year === project.year).length + 1;
  });
  return { data, years };
}

// â”€â”€â”€ Rate limiter: max 5 failed attempts per IP per 15 min â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const loginLimiter = rateLimit({
  windowMs:               15 * 60 * 1000,
  max:                    5,
  standardHeaders:        true,
  legacyHeaders:          false,
  skipSuccessfulRequests: true,
  message: { error: 'Too many login attempts. Please try again in 15 minutes.' },
});

// â”€â”€â”€ Express app â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const app = express();
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(cookieParser());

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /auth/student  â†’  browser hits /api/auth/student
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/auth/student', loginLimiter, async (req, res) => {
  const raw = sanitize(req.body ?? {});
  const { identifier = '', password = '' } = raw;
  const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

  // â”€â”€ Input validation â”€â”€
  if (!identifier)
    return res.status(400).json({ field: 'identifier', error: 'Entry number or email is required.' });
  if (!password)
    return res.status(400).json({ field: 'password', error: 'Password is required.' });
  if (identifier.length > 10 && !EMAIL_RE.test(identifier))
    return res.status(400).json({ field: 'identifier', error: 'Invalid entry number or email.' });
  if (password.length < 8)
    return res.status(400).json({ field: 'password', error: 'Invalid credentials.' });

  try {
    // â”€â”€ Parameterized DB lookup â”€â”€
    const { rows } = await pool.query(
      `SELECT name, password, college_email, entry_number, school
         FROM public.student_login
        WHERE entry_number = $1 OR college_email = $1
        LIMIT 1`,
      [identifier],
    );

    if (!rows.length) {
      console.log(`[AUTH] Student login failed â€” unknown identifier: ${identifier}`);
      await writeLog('student', identifier, 'failure', 'user not found');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const s = rows[0];

    // Guard: if the stored hash is missing or not a valid bcrypt hash, fail cleanly
    if (!s.password || !s.password.startsWith('$2')) {
      console.error(`[AUTH] Student account has no valid password hash: ${identifier}`);
      await writeLog('student', identifier, 'failure', 'invalid password hash in db');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const match = await bcrypt.compare(password, s.password);

    if (!match) {
      console.log(`[AUTH] Student login failed â€” wrong password for: ${identifier}`);
      await writeLog('student', identifier, 'failure', 'invalid password');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    // â”€â”€ Success â”€â”€
    const token = signToken({
      role: 'student', name: s.name, school: s.school,
      email: s.college_email, entryNumber: s.entry_number,
    });
    setAuthCookie(res, token);
    await writeLog('student', identifier, 'success', null);
    console.log(`[AUTH] Student logged in: ${s.name} (${s.entry_number})`);

    return res.json({
      success: true,
      user: {
        role: 'student', name: s.name, school: s.school,
        email: s.college_email, entryNumber: s.entry_number,
      },
    });
  } catch (err) {
    console.error('[POST /auth/student] DB error:', err.message);
    return res.status(500).json({ error: 'Internal server error. Please try again.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /auth/professor  â†’  browser hits /api/auth/professor
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/auth/professor', loginLimiter, async (req, res) => {
  const raw = sanitize(req.body ?? {});
  const { identifier = '', password = '' } = raw;
  const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

  if (!identifier)
    return res.status(400).json({ field: 'identifier', error: 'Professor ID or email is required.' });
  if (!password)
    return res.status(400).json({ field: 'password', error: 'Password is required.' });
  if (identifier.length > 10 && !EMAIL_RE.test(identifier))
    return res.status(400).json({ field: 'identifier', error: 'Invalid professor ID or email.' });
  if (password.length < 8)
    return res.status(400).json({ field: 'password', error: 'Invalid credentials.' });

  try {
    const { rows } = await pool.query(
      `SELECT professor_id, name_of_professor, password, school, professor_mail
         FROM public.professor_login
        WHERE professor_id = $1 OR professor_mail = $1
        LIMIT 1`,
      [identifier],
    );

    if (!rows.length) {
      console.log(`[AUTH] Professor login failed â€” unknown identifier: ${identifier}`);
      await writeLog('professor', identifier, 'failure', 'user not found');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const p = rows[0];

    // Guard: if the stored hash is missing or not a valid bcrypt hash, fail cleanly
    if (!p.password || !p.password.startsWith('$2')) {
      console.error(`[AUTH] Professor account has no valid password hash: ${identifier}`);
      await writeLog('professor', identifier, 'failure', 'invalid password hash in db');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    const match = await bcrypt.compare(password, p.password);

    if (!match) {
      console.log(`[AUTH] Professor login failed â€” wrong password for: ${identifier}`);
      await writeLog('professor', identifier, 'failure', 'invalid password');
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    // â”€â”€ Fetch active roles â”€â”€
    const { rows: roleRows } = await pool.query(
      `SELECT role_code, session_year FROM public.professor_role_assignments
        WHERE professor_id = $1 AND is_active = TRUE
        ORDER BY session_year DESC NULLS LAST`,
      [p.professor_id],
    );
    const roles = roleRows.map(r => r.role_code);
    const roleSessionYears = roleRows.reduce((years, row) => {
      if (row.session_year) {
        years[row.role_code] ??= [];
        if (!years[row.role_code].includes(row.session_year)) years[row.role_code].push(row.session_year);
      }
      return years;
    }, {});
    const sessionYear = roleSessionYears.PROJECT_COORDINATOR?.[0]
      ?? roleSessionYears.INTERNSHIP_COORDINATOR?.[0]
      ?? roleRows.find(r => r.session_year)?.session_year
      ?? null;

    // â”€â”€ Built-in roleâ†’permission defaults â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // These ensure permissions work even before role_permissions is seeded.
    // DB rows (if present) are merged in â€” DB can extend or override these.
    const BUILTIN_PERMISSIONS = {
      HOD: [
        'ASSIGN_INTERNSHIP_COORDINATOR',
        'ASSIGN_PROJECT_COORDINATOR',
        'CREATE_INTERNSHIP_SCHEDULE',
        'EDIT_INTERNSHIP_SCHEDULE',
        'PUBLISH_INTERNSHIP_SCHEDULE',
        'CREATE_PROJECT_SCHEDULE',
        'EDIT_PROJECT_SCHEDULE',
        'PUBLISH_PROJECT_SCHEDULE',
        'VIEW_AUDIT_LOG',
      ],
      INTERNSHIP_COORDINATOR: [
        'MANAGE_INTERNSHIP_FORMS',
        'MANAGE_INTERNSHIP_SUBMISSIONS',
        'MANAGE_INTERNSHIP_PANELS',
        'EVALUATE_INTERNSHIP',
        'DOWNLOAD_INTERNSHIP_ATTENDANCE',
        'DOWNLOAD_INTERNSHIP_MARKSHEET',
      ],
      PROJECT_COORDINATOR: [
        'MANAGE_PROJECT_FORMS',
        'MANAGE_PROJECT_SUBMISSIONS',
        'MANAGE_PROJECT_TEAMS',
        'ALLOCATE_PROJECT_MENTORS',
        'EVALUATE_PROJECT',
        'DOWNLOAD_PROJECT_ATTENDANCE',
        'DOWNLOAD_PROJECT_MARKSHEET',
      ],
    };

    // Collect built-in permissions for all assigned roles
    const builtinPerms = roles.flatMap(r => BUILTIN_PERMISSIONS[r] ?? []);

    // â”€â”€ Fetch additional permissions from DB (if table exists and has rows) â”€â”€
    let dbPerms = [];
    if (roles.length > 0) {
      try {
        const { rows: permRows } = await pool.query(
          `SELECT DISTINCT permission_code FROM public.role_permissions
            WHERE role_code = ANY($1)`,
          [roles],
        );
        dbPerms = permRows.map(r => r.permission_code);
      } catch {
        // role_permissions table may not exist yet â€” silently ignore
      }
    }

    // Merge: deduplicate built-in + DB permissions
    const permissions = [...new Set([...builtinPerms, ...dbPerms])];

    const tokenPayload = {
      role: 'professor', name: p.name_of_professor, school: p.school,
      email: p.professor_mail, professorId: p.professor_id,
      roles, permissions, sessionYear, roleSessionYears,
    };
    const token = signToken(tokenPayload);
    setAuthCookie(res, token);
    await writeLog('professor', identifier, 'success', null);
    console.log(`[AUTH] Professor logged in: ${p.name_of_professor} (${p.professor_id}) roles=[${roles}]`);

    return res.json({
      success: true,
      user: {
        role: 'professor', name: p.name_of_professor, school: p.school,
        email: p.professor_mail, professorId: p.professor_id,
        roles, permissions, sessionYear, roleSessionYears,
      },
    });
  } catch (err) {
    console.error('[POST /auth/professor] DB error:', err.message);
    return res.status(500).json({ error: 'Internal server error. Please try again.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /auth/me  â†’  verify cookie, return user payload
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/auth/me', requireAuth, (req, res) => {
  const { iat, exp, ...user } = req.user;
  res.json({ user });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /auth/logout  â†’  clear cookie
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/auth/logout', (req, res) => {
  res.clearCookie('smvdu_token', { httpOnly: true, sameSite: 'strict' });
  res.json({ success: true });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /internships  â†’  browser hits /api/internships
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Public listing is also consumed by the unauthenticated Home page.
app.get('/internships', async (_req, res) => {
  try {
    const { rows } = await pool.query(`
      SELECT professor_id, mentor_name, designation, school,
             internship_area, internship_title,
             lab_assistant_name, lab_school, time_period, mode
        FROM public.professors_list
       ORDER BY mentor_name ASC
    `);

    const data = rows.map(r => ({
      professorId:      r.professor_id,
      mentorName:       r.mentor_name       ?? '',
      designation:      r.designation       ?? '',
      school:           r.school            ?? '',
      internshipArea:   r.internship_area   ?? '',
      internshipTitle:  r.internship_title  ?? '',
      labAssistantName: (r.lab_assistant_name && r.lab_assistant_name !== 'NA') ? r.lab_assistant_name : null,
      labSchool:        (r.lab_school && r.lab_school !== 'NA') ? r.lab_school : null,
      timePeriod:       r.time_period       ?? '',
      mode:             (r.mode ?? '').toUpperCase(),
    }));

    res.json({ data });
  } catch (err) {
    console.error('[GET /internships] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch internship listings.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/test
// Simple test endpoint to verify Express is mounted
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/test', (req, res) => {
  console.log('[GET /api/test] === TEST ENDPOINT CALLED ===');
  res.json({ message: 'Express API is working!', timestamp: new Date().toISOString() });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /api/faculty/profile
// Fetch faculty profile details (requires authentication)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/faculty/profile', async (req, res) => {
  try {
    // Check auth manually
    const token = req.cookies?.smvdu_token;

    if (!token) {
      return res.status(401).json({ error: 'Not authenticated.' });
    }

    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Invalid token.' });
    }

    const professorId = typeof req.user?.professorId === 'string' ? req.user.professorId.trim() : '';
    if (req.user?.role !== 'professor' || !professorId)
      return res.status(403).json({ error: 'Only authenticated professors can access this profile.' });

    const { rows } = await pool.query(
      `SELECT faculty.professor_id, faculty.name_of_professor, faculty.school,
              faculty.professor_mail, faculty.designation,
              COALESCE((
                SELECT mentor.domains
                  FROM public.mentor_table mentor
                 WHERE mentor.school_name = faculty.school
                   AND (
                     mentor.professor_id = faculty.professor_id
                     OR LOWER(BTRIM(mentor.professor_name)) = LOWER(BTRIM(faculty.name_of_professor))
                   )
                 ORDER BY CASE WHEN mentor.professor_id = faculty.professor_id THEN 0 ELSE 1 END
                 LIMIT 1
              ), '') AS domains
         FROM public.professor_login faculty
        WHERE faculty.professor_id = $1
        LIMIT 1`,
      [professorId],
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Faculty profile not found.' });
    }

    const faculty = rows[0];

    const responseData = {
      professorId: faculty.professor_id,
      name: faculty.name_of_professor,
      school: faculty.school,
      email: faculty.professor_mail,
      designation: faculty.designation,
      status: 'Active',
      domains: faculty.domains,
    };

    res.json(responseData);
  } catch (err) {
    console.error('[GET /api/faculty/profile] Error:', err.message);
    console.error('[GET /api/faculty/profile] Full error:', err);
    res.status(500).json({ error: 'Failed to fetch faculty profile.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /internship-submissions?year=2026
// Fetch student internship submissions filtered by year
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/internship-submissions',
  requireAuth, requireRole('INTERNSHIP_COORDINATOR'),
  requirePermission('MANAGE_INTERNSHIP_SUBMISSIONS'),
  requireInternshipCoordinatorIdentity,
  requireInternshipSubmissionYear,
  requireActiveInternshipCoordinatorAssignment,
  async (req, res) => {
  const { school } = req.internshipCoordinatorIdentity;
  const year = req.internshipSubmissionYear;
  try {
    const { rows } = await pool.query(
      coordinatorInternshipSubmissionsQuery,
      [year, school],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /internship-submissions] Error:', err.message);
    if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
    res.status(500).json({ error: 'Failed to fetch internship submissions.' });
  }
  },
);

app.get('/student/internship-submissions', requireAuth, requireStudent, requireStudentEntryNumber, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT -form1.session_year AS submission_id, form1.entry_number,
              form1.internship_area, form1.title_of_work, form1.description,
              form1.mode, form1.location, form1.start_date, form1.end_date,
              NULL::text AS github_link, form1.session_year, 'FORM1'::text AS form_type
         FROM public.internship_submission_form1 form1
        WHERE form1.entry_number = $1
       UNION ALL
       SELECT form2.session_year AS submission_id, form2.entry_number, form2.internship_area,
              form2.title_of_work, form2.description, form2.mode, form2.location,
              form2.start_date, form2.end_date, form2.github_link,
              form2.session_year, 'FORM2'::text AS form_type
         FROM public.internship_submission_form2 form2
        WHERE form2.entry_number = $1
        ORDER BY start_date DESC NULLS LAST, session_year DESC, submission_id DESC`,
      [req.authenticatedStudentEntryNumber],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /student/internship-submissions] Error:', err.message);
    if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
    res.status(500).json({ error: 'Failed to fetch your internship submissions.' });
  }
});

// One row per Form-I (entry_number, session_year); Form-II is its optional extension.
app.get('/student/internship-opportunities', requireAuth, requireStudent, requireStudentEntryNumber, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT form1.session_year, form1.entry_number,
              form1.internship_area, form1.title_of_work, form1.description,
              form1.mode, form1.location, form1.start_date, form1.end_date,
              (form2.entry_number IS NOT NULL) AS form2_submitted,
              form2.internship_area AS form2_internship_area,
              form2.title_of_work AS form2_title_of_work,
              form2.description AS form2_description,
              form2.mode AS form2_mode, form2.location AS form2_location,
              form2.start_date AS form2_start_date, form2.end_date AS form2_end_date,
              form2.github_link,
              CASE WHEN form2.entry_number IS NOT NULL AND form2.certificate_image IS NOT NULL
                   THEN '/api/internship-submissions/' || form1.session_year::text || '/certificate'
                   ELSE NULL END AS certificate_url
         FROM public.internship_submission_form1 form1
         LEFT JOIN public.internship_submission_form2 form2
           ON form2.entry_number = form1.entry_number
          AND form2.session_year = form1.session_year
        WHERE form1.entry_number = $1
        ORDER BY form1.session_year DESC`,
      [req.authenticatedStudentEntryNumber],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /student/internship-opportunities] Error:', err.message);
    if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
    res.status(500).json({ error: 'Failed to fetch your internship opportunities.' });
  }
});

app.get('/internship-submissions/:submissionId/certificate',
  requireAuth,
  requireInternshipCertificateAccess,
  requireCertificateSubmissionId,
  async (req, res) => {
    const { role, entryNumber, professorId, school } = req.certificateAccess;
    // Form-II rows are keyed by (entry_number, session_year). The path
    // parameter carries the session year; staff must name the student.
    let staffEntryNumber = null;
    if (role !== 'student') {
      const requested = req.query?.entry_number;
      if (typeof requested !== 'string' || !requested.trim() || requested.length > 20)
        return res.status(400).json({ error: 'A valid entry_number query parameter is required.' });
      staffEntryNumber = requested.trim();
    }
    let certificateRows;
    try {
      if (role === 'student') {
        ({ rows: certificateRows } = await pool.query(
          `SELECT certificate_image
             FROM public.internship_submission_form2
            WHERE session_year = $1 AND entry_number = $2`,
          [req.certificateSubmissionId, entryNumber],
        ));
      } else {
        ({ rows: certificateRows } = await pool.query(
          `SELECT internship_submission.certificate_image
             FROM public.internship_submission_form2 internship_submission
             JOIN public.student_login student
               ON student.entry_number = internship_submission.entry_number
             JOIN public.professor_role_assignments assignment
               ON assignment.professor_id = $2
              AND assignment.school = $3
              AND assignment.role_code = 'INTERNSHIP_COORDINATOR'
              AND assignment.is_active = TRUE
              AND (assignment.session_year IS NULL
                   OR assignment.session_year = internship_submission.session_year::text)
            WHERE internship_submission.session_year = $1
              AND internship_submission.entry_number = $4
              AND student.school = $3
            LIMIT 1`,
          [req.certificateSubmissionId, professorId, school, staffEntryNumber],
        ));
      }
    } catch {
      console.error('[GET /internship-submissions/:submissionId/certificate] Database lookup failed.');
      return res.status(500).json({ error: 'Unable to retrieve certificate.' });
    }

    if (!certificateRows.length)
      return res.status(404).json({ error: 'Certificate not found.' });

    let certificate;
    try {
      certificate = await certificateStorage.openObject(certificateRows[0].certificate_image);
    } catch {
      return res.status(404).json({ error: 'Certificate not found.' });
    }
    if (!certificate)
      return res.status(404).json({ error: 'Certificate not found.' });

    res.status(200);
    res.setHeader('Content-Type', certificate.mimeType);
    res.setHeader('Content-Length', certificate.size);
    res.setHeader('Content-Disposition', `attachment; filename="certificate${certificate.extension}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    let responseClosedPrematurely = false;
    let abortCleanupStarted = false;
    const onResponseClose = () => {
      if (res.writableFinished) return;
      responseClosedPrematurely = true;
      if (abortCleanupStarted || certificate.stream.destroyed) return;
      abortCleanupStarted = true;
      certificate.stream.destroy();
    };
    const onResponseFinish = () => res.off('close', onResponseClose);
    res.once('close', onResponseClose);
    res.once('finish', onResponseFinish);
    certificate.stream.on('error', () => {
      if (responseClosedPrematurely || res.destroyed || res.writableEnded || res.writableFinished) return;
      if (!res.headersSent) return res.status(404).json({ error: 'Certificate not found.' });
      return res.destroy();
    });
    return certificate.stream.pipe(res);
  },
);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /opportunity
// Insert a new row into professors_list (Create Opportunity form)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/opportunity', requireAuth, async (req, res) => {
  const professorId = typeof req.user?.professorId === 'string' ? req.user.professorId.trim() : '';
  const mentorName = typeof req.user?.name === 'string' ? req.user.name.trim() : '';
  const school = typeof req.user?.school === 'string' ? req.user.school.trim() : '';
  if (req.user?.role !== 'professor' || !professorId || !mentorName || !school)
    return res.status(403).json({ error: 'Only authenticated professors can create opportunities.' });

  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return res.status(400).json({ error: 'A valid opportunity payload is required.' });

  if (typeof body.internship_area !== 'string' || !body.internship_area.trim())
    return res.status(400).json({ error: 'internship_area is required.' });

  if (['professor_id', 'mentor_name', 'school'].some(field => body[field] != null && typeof body[field] !== 'string'))
    return res.status(400).json({ error: 'Opportunity identity fields must be text when provided.' });
  if (typeof body.professor_id === 'string' && body.professor_id.trim() && body.professor_id.trim() !== professorId)
    return res.status(403).json({ error: 'You can only create opportunities for your own account.' });

  const optionalFields = [
    'designation', 'internship_title', 'lab_assistant_name',
    'lab_school', 'time_period', 'mode',
  ];
  if (optionalFields.some(field => body[field] != null && typeof body[field] !== 'string'))
    return res.status(400).json({ error: 'Opportunity fields must be text.' });

  const mode = (body.mode?.trim() || 'OFFLINE').toUpperCase();
  if (!['OFFLINE', 'ONLINE', 'HYBRID'].includes(mode))
    return res.status(400).json({ error: 'mode must be OFFLINE, ONLINE or HYBRID.' });

  const professor_id = professorId;
  const mentor_name = mentorName;
  const designation = body.designation?.trim() || null;
  const internship_area = body.internship_area.trim();
  const internship_title = body.internship_title?.trim() || null;
  const lab_assistant_name = body.lab_assistant_name?.trim() || 'NA';
  const lab_school = body.lab_school?.trim() || 'NA';
  const time_period = body.time_period?.trim() || null;

  try {
    await pool.query(
      `INSERT INTO public.professors_list
         (professor_id, mentor_name, designation, school,
          internship_area, internship_title,
          lab_assistant_name, lab_school,
          time_period, mode)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        professor_id?.trim()        || null,
        mentor_name?.trim()         || null,
        designation?.trim()         || null,
        school?.trim()              || null,
        internship_area?.trim()     || null,
        internship_title?.trim()    || null,
        lab_assistant_name?.trim()  || 'NA',
        lab_school?.trim()          || 'NA',
        time_period?.trim()         || null,
        mode,
      ],
    );
    res.status(201).json({ success: true });
  } catch (err) {
    console.error('[POST /opportunity] Error:', err.message);
    res.status(500).json({ error: 'Failed to create opportunity.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Actual table: public.submission
//   submission_id  integer PK autoincrement
//   professor_id   varchar(10)
//   year           integer
//   type           varchar(20)   -- 'Project' | 'Internship'
//   start_date     date
//   end_date       date
//   created_at     timestamp     DEFAULT CURRENT_TIMESTAMP
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /submission-window
// Professor creates a submission window â€” professor_id from JWT, never from body
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/submission-window', requireAuth, async (req, res) => {
  const { year, type, formType = 'FORM1', start_date, end_date } = req.body ?? {};
  if (!year || !type || !start_date || !end_date)
    return res.status(400).json({ error: 'year, type, start_date and end_date are required.' });
  if (!['Project', 'Internship'].includes(type))
    return res.status(400).json({ error: 'type must be "Project" or "Internship".' });
  if (!['FORM1', 'FORM2'].includes(formType))
    return res.status(400).json({ error: 'formType must be "FORM1" or "FORM2".' });
  const parsedYear = parseCoordinatorWindowYear(year);
  if (parsedYear === null || new Date(end_date) < new Date(start_date))
    return res.status(400).json({ error: 'A valid year and date range are required.' });

  try {
    const requiredRole = type === 'Project' ? 'PROJECT_COORDINATOR' : 'INTERNSHIP_COORDINATOR';
    const permission = type === 'Project' ? 'MANAGE_PROJECT_FORMS' : 'MANAGE_INTERNSHIP_FORMS';
    const authorized = await authorizeCoordinatorWindow(req, res, {
      role: requiredRole,
      permission,
      yearValue: year,
    });
    if (!authorized) return;

    let rows;
    if (type === 'Project' && formType === 'FORM1') {
      const client = await pool.connect();
      let transactionStarted = false;
      try {
        await client.query('BEGIN');
        transactionStarted = true;
        await acquireProjectForm1EligibilityLock(client, req.user.school, parsedYear);
        if (await projectPanelBatchExists(client, req.coordinatorWindow.school, parsedYear)) {
          await client.query('ROLLBACK');
          transactionStarted = false;
          const batch = await getProjectPanelBatchSummary(client, req.coordinatorWindow.school, parsedYear);
          return res.status(409).json({
            error: 'A Project panel batch already exists for this school and year; no new Form-1 window can be opened.',
            batch: batch && { id: batch.id, status: batch.status, panelCount: batch.panelCount, studentCount: batch.studentCount },
          });
        }
        ({ rows } = await client.query(
          `INSERT INTO public.submission (professor_id, year, type, form_type, start_date, end_date)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING submission_id AS id`,
          [req.coordinatorWindow.professorId, parsedYear, type, formType, start_date, end_date],
        ));
        await client.query('COMMIT');
        transactionStarted = false;
      } catch (err) {
        if (transactionStarted) await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } else {
      ({ rows } = await pool.query(
        `INSERT INTO public.submission (professor_id, year, type, form_type, start_date, end_date)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING submission_id AS id`,
        [req.coordinatorWindow.professorId, parsedYear, type, formType, start_date, end_date],
      ));
    }
    res.status(201).json({ success: true, id: rows[0].id });
  } catch (err) {
    console.error('[POST /submission-window] Error:', err.message);
    res.status(500).json({ error: 'Failed to create submission window.' });
  }
});

// Schema-missing PG errors (42P01 undefined_table, 42703 undefined_column) on internship routes
// are reported as 503 "migration pending" instead of a generic 500. SQL text is never returned.
const SCHEMA_MIGRATION_PENDING_MESSAGE =
  'Internship forms are unavailable: schema migration pending (a pending database update must be applied by an administrator).';

function isSchemaMissingError(err) {
  return err?.code === '42P01' || err?.code === '42703';
}

function sendSchemaMigrationPending(res) {
  return res.status(503).json({
    error: SCHEMA_MIGRATION_PENDING_MESSAGE,
    code: 'SCHEMA_MIGRATION_PENDING',
  });
}

// GET /submission-window/internship
// Lists persisted Internship Form-I/Form-II windows within the authenticated
// coordinator's school and active assignment years. A NULL-year assignment is
// the established general assignment and therefore covers all years.
app.get('/submission-window/internship', requireAuth, async (req, res) => {
  const user = req.user;
  const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
  const school = typeof user?.school === 'string' ? user.school.trim() : '';
  if (user?.role !== 'professor' || !professorId || !school ||
      !Array.isArray(user.roles) || !user.roles.includes('INTERNSHIP_COORDINATOR') ||
      !Array.isArray(user.permissions) || !user.permissions.includes('MANAGE_INTERNSHIP_FORMS')) {
    return res.status(403).json({ error: 'Only an authorized Internship Coordinator can list these forms.' });
  }

  try {
    const { rows: assignments } = await pool.query(
      `SELECT session_year
         FROM public.professor_role_assignments
        WHERE professor_id = $1
          AND school = $2
          AND role_code = 'INTERNSHIP_COORDINATOR'
          AND is_active = TRUE`,
      [professorId, school],
    );
    if (!assignments.length)
      return res.status(403).json({ error: 'An active Internship Coordinator assignment for this school is required.' });

    const { rows } = await pool.query(
      `SELECT submission.submission_id AS id,
              submission.year,
              submission.form_type,
              submission.start_date,
              submission.end_date,
              (publication.submission_id IS NOT NULL) AS published,
              (submission.end_date < CURRENT_DATE) AS closed
         FROM public.submission submission
         JOIN public.professor_login creator
           ON creator.professor_id = submission.professor_id
         LEFT JOIN public.internship_form_publication publication
           ON publication.submission_id = submission.submission_id
        WHERE submission.type = 'Internship'
          AND creator.school = $1
          AND submission.form_type IN ('FORM1', 'FORM2')
          AND EXISTS (
                SELECT 1
                  FROM public.professor_role_assignments assignment
                 WHERE assignment.professor_id = $2
                   AND assignment.school = $1
                   AND assignment.role_code = 'INTERNSHIP_COORDINATOR'
                   AND assignment.is_active = TRUE
                   AND (assignment.session_year IS NULL
                        OR assignment.session_year::text = submission.year::text)
          )
        ORDER BY submission.year DESC, submission.form_type, submission.submission_id DESC`,
      [school, professorId],
    );
    const forms = { form1: [], form2: [] };
    for (const row of rows) {
      const form = {
        id: row.id,
        year: row.year,
        formType: row.form_type,
        published: row.published === true,
        closed: row.closed === true,
        startDate: row.start_date,
        endDate: row.end_date,
      };
      if (row.form_type === 'FORM1') forms.form1.push(form);
      else if (row.form_type === 'FORM2') forms.form2.push(form);
    }
    return res.json({ data: forms });
  } catch (err) {
    console.error('[GET /submission-window/internship] Error:', err.message);
    if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
    return res.status(500).json({ error: 'Failed to fetch Internship forms.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /submission-window/active?type=Project|Internship&includeUpcoming=true
// Returns current windows, plus upcoming windows when requested by the student page.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/submission-window/active', requireAuth, requireStudent, requireStudentEntryNumber, async (req, res) => {
  const { type, includeUpcoming } = req.query;
  try {
    // Each workflow requires its own publication row. A table is only referenced
    // when the requested type (or an unfiltered request) can return that workflow.
    const internshipPublication = `(submission.type <> 'Internship' OR EXISTS (
                 SELECT 1
                   FROM public.internship_form_publication publication
                  WHERE publication.submission_id = submission.submission_id
               ))`;
    const projectPublication = `(submission.type <> 'Project' OR EXISTS (
                 SELECT 1
                   FROM public.project_form_publication publication
                  WHERE publication.submission_id = submission.submission_id
               ))`;
    const publicationFilter = type === 'Project'
      ? `
          AND ${projectPublication}`
      : type === 'Internship'
        ? `
          AND ${internshipPublication}`
        : `
          AND ${internshipPublication}
          AND ${projectPublication}`;
    const { rows } = await pool.query(
      `SELECT submission.submission_id AS id, submission.professor_id, submission.year,
              submission.type, submission.form_type, submission.start_date, submission.end_date,
              CURRENT_DATE BETWEEN submission.start_date AND submission.end_date AS is_open
         FROM public.submission submission
         JOIN public.professor_login professor ON professor.professor_id = submission.professor_id
         JOIN public.student_login student ON student.entry_number = $2
        WHERE (CURRENT_DATE BETWEEN submission.start_date AND submission.end_date
               OR ($3::boolean AND submission.start_date > CURRENT_DATE))
          AND professor.school = student.school
          AND student.year = submission.year
          AND ($1::text IS NULL OR submission.type = $1)${publicationFilter}
        ORDER BY submission.start_date ASC, submission.end_date ASC`,
      [type || null, req.authenticatedStudentEntryNumber, includeUpcoming === 'true'],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /submission-window/active] Error:', err.message);
    if (isSchemaMissingError(err)) {
      const missingProject = /project_form_publication/.test(String(err.message));
      return missingProject
        ? res.status(503).json({ error: 'Project forms are unavailable: schema migration pending (a pending database update must be applied by an administrator).', code: 'SCHEMA_MIGRATION_PENDING' })
        : sendSchemaMigrationPending(res);
    }
    res.status(500).json({ error: 'Failed to fetch active submission windows.' });
  }
});

// POST /submission-window/:windowId/close
// Closes an Internship form window now (see closeSubmissionWindow for the date rule).
app.post('/submission-window/:windowId/close', requireAuth, async (req, res) => {
  const user = req.user;
  const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
  const school = typeof user?.school === 'string' ? user.school.trim() : '';
  const windowId = parseStrictPositiveInteger(req.params?.windowId);
  if (user?.role !== 'professor' || !professorId || !school ||
      !Array.isArray(user.roles) || !user.roles.includes('INTERNSHIP_COORDINATOR') ||
      !Array.isArray(user.permissions) || !user.permissions.includes('MANAGE_INTERNSHIP_FORMS'))
    return res.status(403).json({ error: 'Only an authorized Internship Coordinator can close this form.' });
  if (windowId === null)
    return res.status(400).json({ error: 'A valid submission window ID is required.' });
  const result = await closeSubmissionWindow(pool, {
    windowId, professorId, school, type: 'Internship', roleCode: 'INTERNSHIP_COORDINATOR',
    label: 'Internship', routeName: 'POST /submission-window/:windowId/close',
  });
  return res.status(result.status).json(result.body);
});

// POST /submission-window/:windowId/publish
// Internship forms remain unavailable to students until the assigned coordinator publishes them.
app.post('/submission-window/:windowId/publish', requireAuth, async (req, res) => {
  const user = req.user;
  const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
  const school = typeof user?.school === 'string' ? user.school.trim() : '';
  const windowId = parseStrictPositiveInteger(req.params?.windowId);
  if (user?.role !== 'professor' || !professorId || !school ||
      !Array.isArray(user.roles) || !user.roles.includes('INTERNSHIP_COORDINATOR') ||
      !Array.isArray(user.permissions) || !user.permissions.includes('MANAGE_INTERNSHIP_FORMS'))
    return res.status(403).json({ error: 'Only an authorized Internship Coordinator can publish this form.' });
  if (windowId === null)
    return res.status(400).json({ error: 'A valid submission window ID is required.' });

  let client;
  let transactionStarted = false;
  let commitAttempted = false;
  let discardClient = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    const { rows: windows } = await client.query(
      `SELECT submission.submission_id, submission.year, submission.form_type
         FROM public.submission submission
         JOIN public.professor_login professor
           ON professor.professor_id = submission.professor_id
        WHERE submission.submission_id = $1
          AND submission.type = 'Internship'
          AND professor.school = $2
        FOR UPDATE OF submission`,
      [windowId, school],
    );
    if (!windows.length) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(404).json({ error: 'Internship form window not found.' });
    }
    const academicYear = Number(windows[0].year);
    const formType = windows[0].form_type;
    if (!Number.isInteger(academicYear) || academicYear < 1900 || academicYear > 2200 ||
        !['FORM1', 'FORM2'].includes(formType)) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(409).json({ error: 'The form window has an invalid academic year.' });
    }
    const { rows: assignments } = await client.query(
      `SELECT 1
         FROM public.professor_role_assignments
        WHERE professor_id = $1
          AND school = $2
          AND role_code = 'INTERNSHIP_COORDINATOR'
          AND is_active = TRUE
          AND (session_year = $3 OR session_year IS NULL)
        LIMIT 1
        FOR SHARE`,
      [professorId, school, academicYear],
    );
    if (!assignments.length) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(403).json({ error: 'An active Internship Coordinator assignment for this school and year is required.' });
    }
    const publication = await client.query(
      `INSERT INTO public.internship_form_publication (submission_id, published_at)
       VALUES ($1, CURRENT_TIMESTAMP)
       ON CONFLICT (submission_id) DO NOTHING`,
      [windowId],
    );
    if (publication.rowCount === 0) {
      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({
        success: true, published: true, alreadyPublished: true,
        notified: 0, notificationCount: 0, eligibleCount: 0, skippedCount: 0,
      });
    }
    const eventKey = `INTERNSHIP_FORM_PUBLISHED:${windowId}`;
    const { rows: eligibleRows } = await client.query(
      `SELECT COUNT(*)::int AS eligible
         FROM public.student_login student
        WHERE student.school = $1 AND student.year = $2`,
      [school, academicYear],
    );
    const eligibleCount = Number(eligibleRows?.[0]?.eligible) || 0;
    const { rows: notified } = await client.query(
      `INSERT INTO public.notifications
         (recipient_student_entry_number, notification_type, title, message,
          related_role, sender_professor_id, event_key)
       SELECT student.entry_number, 'FORM_PUBLISHED', $1, $2,
              'INTERNSHIP_COORDINATOR', $3, $4
         FROM public.student_login student
        WHERE student.school = $5 AND student.year = $6
       ON CONFLICT (recipient_student_entry_number, event_key)
         WHERE recipient_student_entry_number IS NOT NULL AND event_key IS NOT NULL
       DO NOTHING
       RETURNING notification_id`,
      [
        `Internship Form-${formType === 'FORM1' ? 'I' : 'II'} is available`,
        `The internship form for session ${academicYear} is now available.`,
        professorId, eventKey, school, academicYear,
      ],
    );
    const coordinatorNotified = await insertCoordinatorPublicationNotice(client, {
      kind: 'INTERNSHIP', windowId, formType, academicYear, professorId, roleCode: 'INTERNSHIP_COORDINATOR',
    });
    commitAttempted = true;
    await client.query('COMMIT');
    transactionStarted = false;
    return res.json({
      success: true, published: true, alreadyPublished: false, coordinatorNotified,
      notified: notified.length, notificationCount: notified.length,
      eligibleCount, skippedCount: Math.max(eligibleCount - notified.length, 0),
      ...(eligibleCount === 0 ? { message: 'No eligible students were found for this school and session.' } : {}),
    });
  } catch (err) {
    if (commitAttempted) discardClient = true;
    if (client && transactionStarted && !commitAttempted) {
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        discardClient = true;
        console.error('[POST /submission-window/:windowId/publish] Rollback failed:', rollbackError.message);
      }
    }
    console.error('[POST /submission-window/:windowId/publish] Error:', err.message);
    if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
    return res.status(500).json({ error: 'Failed to publish internship form.' });
  } finally {
    client?.release(discardClient ? new Error('Internship form publication outcome is uncertain.') : undefined);
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /project-submission-form
// Student submits project info (JSON body, no file upload)
//
// Expected DDL (run once):
//   CREATE TABLE IF NOT EXISTS public.project_submission (
//     id             BIGSERIAL PRIMARY KEY,
//     window_id      INTEGER      REFERENCES public.submission(submission_id),
//     entry_number   VARCHAR(20)  NOT NULL,
//     name           VARCHAR(150) NOT NULL,
//     project_title  VARCHAR(255) NOT NULL,
//     description    TEXT,
//     project_area   VARCHAR(150),
//     member1_name   VARCHAR(150),
//     member1_entry  VARCHAR(20),
//     member2_name   VARCHAR(150),
//     member2_entry  VARCHAR(20),
//     submitted_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/project-submission-form', requireAuth, requireStudent, (_req, res) => {
  res.status(410).json({ error: 'This legacy project submission endpoint is retired. Use the team-based project submission workflow.' });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /internship-submission-form
// Student submits internship info with a required certificate file upload
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
import { createRequire } from 'module';
const require    = createRequire(import.meta.url);
const multer     = require('multer');
const nodePath   = require('path');

const certStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    certificateStorage.prepareStagingDirectory().then(directory => cb(null, directory), () => {
      const error = new Error('Certificate storage is unavailable.');
      error.code = 'CERTIFICATE_STORAGE_UNAVAILABLE';
      cb(error);
    });
  },
  filename:    (req, _file, cb) => {
    const filename = certificateStorage.createStagingName();
    req.certificateStagingName = filename;
    certificateStorageCapacity.trackFile(req.certificateStorageReservation, 'staging', filename);
    cb(null, filename);
  },
});
const allowedCertificateTypes = new Map([
  ['.pdf', new Set(['application/pdf'])],
  ['.png', new Set(['image/png'])],
  ['.jpg', new Set(['image/jpeg'])],
  ['.jpeg', new Set(['image/jpeg'])],
]);

function isAllowedCertificateFile(file) {
  const extension = nodePath.extname(file.originalname).toLowerCase();
  return allowedCertificateTypes.get(extension)?.has(file.mimetype) ?? false;
}

export const CERTIFICATE_MULTIPART_LIMITS = Object.freeze({
  fileSize: MAX_CERTIFICATE_SIZE,
  files: 1,
  fields: 14,
  parts: 14,
  fieldSize: 1024 * 1024,
  fieldNameSize: 100,
});

const certUpload = multer({
  storage: certStorage,
  limits: CERTIFICATE_MULTIPART_LIMITS,
  fileFilter: (_req, file, cb) => {
    if (isAllowedCertificateFile(file)) return cb(null, true);
    return cb(new Error('Certificate must be a PDF, JPG, JPEG, or PNG file.'));
  },
});

function multerMiddleware(req, res, next) {
  certUpload.single('certificate_image')(req, res, error => {
    if (!error) return next();
    const unsupportedType = error.message === 'Certificate must be a PDF, JPG, JPEG, or PNG file.';
    const messagesByCode = {
      LIMIT_FILE_COUNT: 'Only one certificate file is allowed.',
      LIMIT_FIELD_COUNT: 'The form contains too many fields.',
      LIMIT_PART_COUNT: 'The multipart form contains too many parts.',
      LIMIT_FIELD_KEY: 'A form field name is too long.',
      LIMIT_FIELD_NESTING: 'A form field name is too deeply nested.',
      LIMIT_FIELD_ARRAY_INDEX: 'A form field index is too large.',
      INVALID_FIELD_NAME: 'A form field name is invalid.',
      MISSING_FIELD_NAME: 'A form field name is required.',
      LIMIT_UNEXPECTED_FILE: 'An unexpected file field was supplied.',
    };
    const capacityFailure = error.code === 'ENOSPC' || error.code === 'EDQUOT' || error.code === 'CERTIFICATE_STORAGE_UNAVAILABLE';
    const status = capacityFailure ? 503 : error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_FIELD_VALUE'
      ? 413
      : unsupportedType || Object.hasOwn(messagesByCode, error.code) ? 400 : 500;
    const message = capacityFailure
      ? 'Certificate storage is temporarily unavailable.'
      : error.code === 'LIMIT_FILE_SIZE'
      ? 'Certificate must be no larger than 10 MB.'
      : error.code === 'LIMIT_FIELD_VALUE'
        ? 'A form field value is too large.'
        : unsupportedType
          ? 'Certificate must be a PDF, JPG, JPEG, or PNG file.'
          : messagesByCode[error.code] ?? 'Certificate upload failed.';

    void (async () => {
      try {
        const stagedName = req.file?.filename ?? req.certificateStagingName;
        if (stagedName) await certificateStorage.cleanupStagedFile(stagedName);
      } catch (cleanupError) {
        certificateStorageCapacity.recordCleanupFailure(certificateCleanupContext(
          req, 'cleanup_staged_file', req.file?.filename ?? req.certificateStagingName, cleanupError));
      }
      // The upload's work is over; the slow storage verification below must not hold the slot.
      if (capacityFailure) refundCertificateUploadAttempt(req);
      releaseCertificateUploadAdmission(req);
      try { await finishCertificateStorageReservation(req, {}); }
      catch (finishError) {
        certificateStorageCapacity.recordCleanupFailure(certificateCleanupContext(req, 'finish_reservation', undefined, finishError));
      }
      try {
        if (capacityFailure) certificateStorageCapacity.recordRejection('uploadError');
        if (capacityFailure) res.setHeader('Retry-After', '60');
        if (!res.destroyed && !res.writableEnded) res.status(status).json({ error: message });
      } finally {
        releaseCertificateUploadAdmission(req);
      }
    })().catch(unexpectedError => {
      certificateStorageCapacity.recordCleanupFailure(certificateCleanupContext(req, 'upload_error_response', undefined, unexpectedError));
      releaseCertificateUploadAdmission(req);
    });
  });
}

function parseStrictPositiveInteger(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

const internshipModeValues = new Map([
  ['OFFLINE', 'offline'],
  ['ONLINE', 'online'],
  ['HYBRID', 'mixed'],
]);

app.post('/internship-submission-form',
  requireAuth,
  requireStudent,
  requireStudentIdentity,
  studentCertificateUploadLimiter,
  certificateUploadAdmissionMiddleware,
  certificateStorageCapacityAdmission,
  multerMiddleware,
  async (req, res) => {
    const stageName = req.file?.filename ?? req.certificateStagingName;
    let client;
    let transactionStarted = false;
    let form2InsertAttempted = false;
    let commitAttempted = false;
    let committed = false;
    let rollbackConfirmed = false;
    let storageKey;

    const rollback = async () => {
      if (!client || !transactionStarted || commitAttempted) return;
      await client.query('ROLLBACK');
      transactionStarted = false;
      rollbackConfirmed = true;
    };

    try {
      const {
        mode,
        internship_area, title_of_work, description,
        location, start_date, end_date, github_link, window_id, year,
      } = req.body ?? {};
      const windowId = parseStrictPositiveInteger(window_id);
      if (windowId === null)
        return res.status(400).json({ error: 'A valid Internship form window is required.' });
      if (year !== undefined && (typeof year !== 'string' || !/^\d{4}$/.test(year) || Number(year) < 1900 || Number(year) > 2200))
        return res.status(400).json({ error: 'A valid four-digit academic year is required.' });

      const normalizedMode = mode === undefined
        ? 'OFFLINE'
        : typeof mode === 'string'
          ? (mode.trim() || 'OFFLINE').toUpperCase()
          : '';
      const databaseMode = internshipModeValues.get(normalizedMode);
      const internshipArea = typeof internship_area === 'string' ? internship_area.trim() : '';
      const titleOfWork = typeof title_of_work === 'string' ? title_of_work.trim() : '';
      const submissionDescription = typeof description === 'string' ? description.trim() : '';
      const submissionLocation = typeof location === 'string' ? location.trim() : '';
      const githubLink = typeof github_link === 'string' ? github_link.trim() : '';
      const startDate = parseIsoDate(start_date);
      const endDate = parseIsoDate(end_date);
      const entryNumber = req.user.entryNumber.trim();
      const studentName = req.user.name.trim();
      const studentEmail = req.user.email.trim();

      if (!databaseMode)
        return res.status(400).json({ error: 'mode must be OFFLINE, ONLINE, or HYBRID.' });
      if (!internshipArea || internshipArea.length > 150)
        return res.status(400).json({ error: 'internship_area is required and must be at most 150 characters.' });
      if (!titleOfWork || titleOfWork.length > 200)
        return res.status(400).json({ error: 'title_of_work is required and must be at most 200 characters.' });
      if (!submissionDescription)
        return res.status(400).json({ error: 'description is required.' });
      if (location !== undefined && typeof location !== 'string')
        return res.status(400).json({ error: 'location must be a string when provided.' });
      if (submissionLocation.length > 100)
        return res.status(400).json({ error: 'location must be at most 100 characters.' });
      if (!startDate || !endDate || endDate < startDate)
        return res.status(400).json({ error: 'Valid start_date and end_date are required, and end_date must not precede start_date.' });
      if ((endDate - startDate) / 86_400_000 > 365)
        return res.status(400).json({ error: 'Internship duration must not exceed 365 days.' });
      if (entryNumber.length > 10 || studentName.length > 100 || studentEmail.length > 150)
        return res.status(400).json({ error: 'Authenticated student identity exceeds the database field limits.' });

      client = await pool.connect();
      await client.query('BEGIN');
      transactionStarted = true;
      const { rows: windows } = await client.query(
        `SELECT submission.submission_id, submission.year, submission.form_type,
                professor.school
           FROM public.submission submission
           JOIN public.professor_login professor ON professor.professor_id = submission.professor_id
           JOIN public.internship_form_publication publication
             ON publication.submission_id = submission.submission_id
          WHERE submission.submission_id = $1
            AND submission.type = 'Internship'
            AND submission.form_type IN ('FORM1', 'FORM2')
            AND professor.school = $2
            AND CURRENT_DATE BETWEEN submission.start_date AND submission.end_date
          FOR SHARE OF submission`,
        [windowId, req.user.school],
      );
      if (!windows.length)
      {
        await rollback();
        return res.status(403).json({ error: 'The published Internship form window is closed or unavailable.' });
      }
      const submissionYear = Number(windows[0].year);
      if (!Number.isInteger(submissionYear) || submissionYear < 1900 || submissionYear > 2200) {
        await rollback();
        return res.status(409).json({ error: 'The selected form window has an invalid academic year.' });
      }
      if (year !== undefined && Number(year) !== submissionYear) {
        await rollback();
        return res.status(400).json({ error: 'The selected window does not match the submitted academic year.' });
      }
      const { rows: students } = await client.query(
        `SELECT entry_number, name, college_email, school, year
           FROM public.student_login
          WHERE entry_number = $1
          FOR SHARE`,
        [entryNumber],
      );
      if (!students.length || students[0].school !== windows[0].school ||
          Number(students[0].year) !== submissionYear) {
        await rollback();
        return res.status(403).json({ error: 'The authenticated student is not eligible for this school and session.' });
      }
      const student = students[0];
      if (String(student.entry_number).trim() !== entryNumber ||
          typeof student.name !== 'string' || !student.name.trim() || student.name.length > 100 ||
          typeof student.college_email !== 'string' || !student.college_email.trim() || student.college_email.length > 150) {
        await rollback();
        return res.status(403).json({ error: 'The authenticated student record is incomplete.' });
      }

      let certificateUrl = null;
      if (windows[0].form_type === 'FORM1') {
        await client.query(
          `INSERT INTO public.internship_submission_form1
             (entry_number, name, college_email, mode, internship_area,
              title_of_work, description, location, start_date, end_date, session_year)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [student.entry_number, student.name, student.college_email, databaseMode,
            internshipArea, titleOfWork, submissionDescription, submissionLocation,
            start_date, end_date, submissionYear],
        );
      } else {
        if (!req.file)
          return res.status(400).json({ error: 'A certificate file is required for Form-II.' });
        if (github_link !== undefined && typeof github_link !== 'string')
          return res.status(400).json({ error: 'github_link must be a string when provided.' });
        if (githubLink) {
          try {
            const parsedGithubUrl = new URL(githubLink);
            if (parsedGithubUrl.protocol !== 'https:' || parsedGithubUrl.hostname.toLowerCase() !== 'github.com' || !parsedGithubUrl.pathname || githubLink.length > 255)
              throw new Error('invalid');
          } catch {
            return res.status(400).json({ error: 'github_link must be a valid HTTPS GitHub URL no longer than 255 characters.' });
          }
        }
        const { rows: form1Rows } = await client.query(
          `SELECT 1 FROM public.internship_submission_form1
            WHERE entry_number = $1 AND session_year = $2
            FOR SHARE`,
          [student.entry_number, submissionYear],
        );
        if (!form1Rows.length) {
          await rollback();
          return res.status(409).json({ error: 'Submit Form-I for this academic session before Form-II.' });
        }
        // Reject a duplicate before the certificate is promoted into storage. The
        // primary key stays the final guard against a concurrent duplicate (23505).
        const { rows: form2Rows } = await client.query(
          `SELECT 1 FROM public.internship_submission_form2
            WHERE entry_number = $1 AND session_year = $2
            FOR SHARE`,
          [student.entry_number, submissionYear],
        );
        if (form2Rows.length) {
          await rollback();
          return res.status(409).json({ error: 'A Form-II submission already exists for this academic session.' });
        }
        await certificateStorage.validateStagedFile(req.file);
        storageKey = certificateStorage.createObjectKey();
        certificateStorageCapacity.trackFile(req.certificateStorageReservation, 'objects', storageKey);
        await certificateStorage.promoteStagedFile(stageName, storageKey);
        form2InsertAttempted = true;
        const { rows: insertedRows } = await client.query(
          `INSERT INTO public.internship_submission_form2
             (entry_number, name, college_email, mode,
              internship_area, title_of_work, description, location,
              start_date, end_date, certificate_image, github_link, session_year,
              window_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           RETURNING entry_number, session_year`,
          [student.entry_number, student.name, student.college_email,
            databaseMode, internshipArea, titleOfWork, submissionDescription,
            submissionLocation, start_date, end_date, storageKey,
            githubLink || null, submissionYear, windows[0].submission_id],
        );
        if (!insertedRows.length) throw new Error('Internship Form-II insert returned no identifier.');
        certificateUrl = `/api/internship-submissions/${encodeURIComponent(insertedRows[0].session_year)}/certificate`;
      }
      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      committed = true;
      // Accepted: consume the student's quota and free the slot before the
      // response is written, so the client's next request cannot see it held.
      acceptCertificateUploadAttempt(req);
      releaseCertificateUploadAdmission(req);
      res.status(201).json({ success: true, certificate_url: certificateUrl });
    } catch (err) {
      if (client && transactionStarted && !commitAttempted) {
        try { await rollback(); } catch {}
      }
      if (err instanceof CertificateValidationError)
        return res.status(400).json({ error: err.message });
      if (err.code === '23505') {
        if (form2InsertAttempted)
          return res.status(409).json({ error: 'A Form-II submission already exists for this academic session.' });
        return res.status(409).json({ error: 'An internship submission already exists for this academic year.' });
      }
      if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
      if (err.code === 'ENOSPC' || err.code === 'EDQUOT') {
        refundCertificateUploadAttempt(req);
        certificateStorageCapacity.recordRejection('uploadError');
        res.setHeader('Retry-After', '60');
        return res.status(503).json({ error: 'Certificate storage is temporarily unavailable.' });
      }
      console.error('[POST /internship-submission-form] Submission failed.');
      res.status(500).json({ error: 'Failed to save internship submission.' });
    } finally {
      if (stageName) {
        try { await certificateStorage.cleanupStagedFile(stageName); }
        catch (cleanupError) {
          certificateStorageCapacity.recordCleanupFailure(certificateCleanupContext(req, 'cleanup_staged_file', stageName, cleanupError));
        }
      }
      if (storageKey && !committed && rollbackConfirmed) {
        try { await certificateStorage.cleanupObject(storageKey); }
        catch (cleanupError) {
          certificateStorageCapacity.recordCleanupFailure(certificateCleanupContext(req, 'cleanup_object', storageKey, cleanupError));
        }
      }
      try {
        client?.release((commitAttempted && !committed) || transactionStarted
          ? new Error('Certificate transaction outcome is uncertain.')
          : undefined);
      } finally {
        // Work is finished: free the concurrency slot before the slow storage
        // inventory verification (disk protection stays with the reservation).
        releaseCertificateUploadAdmission(req);
      }
      try {
        await finishCertificateStorageReservation(req, {
          expectedObjectKey: committed ? storageKey : null,
          retainedObjectKey: !rollbackConfirmed && storageKey ? storageKey : null,
        });
      } catch (finishError) {
        certificateStorageCapacity.recordCleanupFailure(certificateCleanupContext(req, 'finish_reservation', undefined, finishError));
      }
    }
  }
);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /faculty/internship-opportunity
// Returns the professors_list row for the currently logged-in professor
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/faculty/internship-opportunity', async (req, res) => {
  const token = req.cookies?.smvdu_token;
  if (!token) return res.status(401).json({ error: 'Not authenticated.' });
  let professorId;
  let school;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'professor' ||
        typeof decoded.professorId !== 'string' || !decoded.professorId.trim() ||
        typeof decoded.school !== 'string' || !decoded.school.trim())
      return res.status(403).json({ error: 'Only authenticated professors can view this opportunity.' });
    professorId = decoded.professorId.trim();
    school = decoded.school.trim();
  } catch {
    return res.status(401).json({ error: 'Invalid token.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT professor_id, mentor_name, designation, school,
              internship_area, internship_title, time_period, mode
         FROM public.professors_list
        WHERE professor_id = $1
          AND school = $2
        LIMIT 1`,
      [professorId, school],
    );
    if (rows.length === 0) return res.json({ data: null });
    res.json({ data: rows[0] });
  } catch (err) {
    console.error('[GET /faculty/internship-opportunity] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch internship opportunity.' });
  }
});

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// HOD ROUTES
// All routes require auth + HOD role or specific permission.
//
// Required DDL (run once):
//
//   CREATE TABLE IF NOT EXISTS public.professor_role_assignments (
//     id            BIGSERIAL PRIMARY KEY,
//     professor_id  VARCHAR(10)  NOT NULL REFERENCES public.professor_login(professor_id),
//     role_code     VARCHAR(50)  NOT NULL,
//     school        VARCHAR(100) NOT NULL,
//     assigned_by   VARCHAR(10),
//     effective_from DATE        NOT NULL DEFAULT CURRENT_DATE,
//     effective_to   DATE,
//     is_active      BOOLEAN     NOT NULL DEFAULT TRUE,
//     created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
//   );
//
//   CREATE TABLE IF NOT EXISTS public.role_permissions (
//     role_code       VARCHAR(50)  NOT NULL,
//     permission_code VARCHAR(100) NOT NULL,
//     PRIMARY KEY (role_code, permission_code)
//   );
//
//   CREATE TABLE IF NOT EXISTS public.notifications (
//     notification_id         BIGSERIAL PRIMARY KEY,
//     recipient_professor_id  VARCHAR(50)  (professor ID),
//     recipient_student_entry_number VARCHAR(50) (student entry number),
//     notification_type       VARCHAR(50)  NOT NULL,
//     title                   VARCHAR(100) NOT NULL,
//     message                 TEXT,
//     related_role            VARCHAR(50),
//     sender_professor_id     VARCHAR(10) REFERENCES public.professor_login(professor_id),
//     attachment_id           BIGINT REFERENCES public.panel_allocation_files(id),
//     is_read                 BOOLEAN      NOT NULL DEFAULT FALSE,
//     read_at                 TIMESTAMPTZ,
//     created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );
//
//   CREATE TABLE IF NOT EXISTS public.audit_logs (
//     id                  BIGSERIAL PRIMARY KEY,
//     actor_professor_id  VARCHAR(10)  NOT NULL,
//     action              VARCHAR(100) NOT NULL,
//     target_professor_id VARCHAR(10),
//     details             JSONB,
//     created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /hod/professors
// Returns professors in HOD's school.
// Coordinator exclusions apply across all session years; other exclusions may
// be scoped with ?sessionYear.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/hod/professors', requireAuth, requireRole('HOD'), requireHodIdentity, requireHodSchoolAssignment, async (req, res) => {
  const school  = req.user.school;
  const exclude = req.query.exclude ?? null; // role_code to exclude
  const rawSessionYear = req.query.sessionYear;
  if (rawSessionYear !== undefined && (
    typeof rawSessionYear !== 'string' ||
    !/^\d{4}$/.test(rawSessionYear) ||
    Number(rawSessionYear) < 2000 || Number(rawSessionYear) > 2099
  )) return res.status(400).json({ error: 'sessionYear must be a four-digit year.' });
  const sessionYear = rawSessionYear ?? null;
  const excludeRoles = exclude === 'INTERNSHIP_COORDINATOR'
    ? ['INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR']
    : exclude === 'PROJECT_COORDINATOR'
      ? ['PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR']
      : exclude ? [exclude] : null;
  try {
    const { rows } = await pool.query(
      `SELECT pl.professor_id, pl.name_of_professor, pl.school, pl.designation
         FROM public.professor_login pl
        WHERE pl.school = $1
          AND EXISTS (
                SELECT 1 FROM public.professor_role_assignments hod
                 WHERE hod.professor_id = $4
                   AND hod.role_code = 'HOD'
                   AND hod.is_active = TRUE
                   AND hod.school = $1
              )
          AND ($2::text[] IS NULL OR pl.professor_id NOT IN (
                SELECT professor_id FROM public.professor_role_assignments
                 WHERE role_code = ANY($2::text[]) AND is_active = TRUE
                   AND (
                     $3::text IS NULL
                     OR role_code IN ('INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR')
                     OR session_year = $3
                   )
              ))
        ORDER BY pl.name_of_professor ASC`,
      [school, excludeRoles, sessionYear, req.user.professorId],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /hod/professors] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch professors.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /hod/coordinators
// Returns current active coordinators (internship + project) for HOD's school
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/hod/coordinators', requireAuth, requireRole('HOD'), requireHodIdentity, requireHodSchoolAssignment, async (req, res) => {
  const school = req.user.school;
  try {
    const { rows } = await pool.query(
      `SELECT pra.professor_id, pra.role_code, pra.effective_from, pra.session_year,
              pl.name_of_professor, pl.designation
         FROM public.professor_role_assignments pra
         JOIN public.professor_login pl ON pl.professor_id = pra.professor_id
        WHERE pra.school = $1
          AND pra.role_code IN ('INTERNSHIP_COORDINATOR','PROJECT_COORDINATOR')
          AND pra.is_active = TRUE
          AND EXISTS (
                SELECT 1 FROM public.professor_role_assignments hod
                 WHERE hod.professor_id = $2
                   AND hod.role_code = 'HOD'
                   AND hod.is_active = TRUE
                   AND hod.school = $1
              )
        ORDER BY pra.session_year DESC, pra.role_code`,
      [school, req.user.professorId],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /hod/coordinators] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch coordinators.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /hod/coordinators/internship
// Assign a new Internship Coordinator (atomic transaction)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/hod/coordinators/internship',
  requireAuth, requireRole('HOD'), requirePermission('ASSIGN_INTERNSHIP_COORDINATOR'), requireHodIdentity,
  async (req, res) => {
    const hodId  = req.user.professorId;
    const school = req.user.school;
    const { professorId, sessionYear } = req.body ?? {};
    const normalizedSessionYear = sessionYear == null || sessionYear === ''
      ? null
      : String(sessionYear).trim();

    if (typeof professorId !== 'string' || !professorId.trim())
      return res.status(400).json({ error: 'professorId is required.' });
    if (normalizedSessionYear === null ||
        !/^\d{4}$/.test(normalizedSessionYear) ||
        Number(normalizedSessionYear) < 2000 || Number(normalizedSessionYear) > 2099)
      return res.status(400).json({ error: 'sessionYear must be a four-digit year.' });

    const client = await pool.connect();
    let transactionStarted = false;
    let beginAttempted = false;
    let commitAttempted = false;
    let discardClient = false;
    const rollbackTransaction = async () => {
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        discardClient = true;
        throw rollbackError;
      }
    };
    try {
      beginAttempted = true;
      await client.query('BEGIN');
      transactionStarted = true;
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        [`coordinator-assignment:${school}`, 'assignment'],
      );

      // 1. Verify HOD
      const { rows: hodCheck } = await client.query(
        `SELECT 1 FROM public.professor_role_assignments
          WHERE professor_id = $1 AND role_code = 'HOD' AND is_active = TRUE AND school = $2`,
        [hodId, school],
      );
      if (!hodCheck.length) {
        await rollbackTransaction();
        return res.status(403).json({ error: 'An active HOD assignment for this school is required.' });
      }

      // 2. Verify selected professor belongs to same school
      const { rows: profRows } = await client.query(
        `SELECT school, name_of_professor FROM public.professor_login WHERE professor_id = $1`,
        [professorId],
      );
      if (!profRows.length) throw new Error('Professor not found.');
      if (profRows[0].school !== school)
        throw new Error('Professor must belong to the same school.');

      const conflict = await findCoordinatorAssignmentConflict(client, {
        school, professorId, roleCode: 'INTERNSHIP_COORDINATOR', sessionYear: normalizedSessionYear,
      });
      if (conflict) {
        await rollbackTransaction();
        return res.status(409).json({
          error: conflict === 'year_occupied'
            ? 'To assign a new coordinator, remove the previously assigned coordinator.'
            : 'A faculty member can be assigned as a coordinator for only one role and one session year.',
        });
      }

      // 4. Insert new assignment
      const { rows: assignmentRows } = await client.query(
        `INSERT INTO public.professor_role_assignments
           (professor_id, role_code, school, assigned_by, effective_from, session_year)
         VALUES ($1, 'INTERNSHIP_COORDINATOR', $2, $3, CURRENT_DATE, $4)
         RETURNING assignment_id`,
        [professorId, school, hodId, normalizedSessionYear],
      );

      // 5. Notification
      await client.query(
        `INSERT INTO public.notifications
           (recipient_professor_id, notification_type, title, message, related_role)
         VALUES ($1, 'ROLE_ASSIGNMENT',
           'Internship Coordinator Assigned',
           'You have been assigned as Internship Coordinator for ' || $2 || ' (Session ' || $3 || ').',
           'INTERNSHIP_COORDINATOR')`,
        [professorId, school, normalizedSessionYear ?? ''],
      );
      const studentNotificationCount = await notifyStudentCohort(client, {
        school,
        sessionYear: normalizedSessionYear,
        notificationType: 'COORDINATOR_ASSIGNED',
        title: 'Internship Coordinator Assigned',
        message: `${profRows[0].name_of_professor} has been assigned as Internship Coordinator for session ${normalizedSessionYear}.`,
        relatedRole: 'INTERNSHIP_COORDINATOR',
        senderProfessorId: hodId,
        eventKey: `COORDINATOR_ASSIGNED:${assignmentRows[0].assignment_id}`,
      });

      // 6. Audit log
      await client.query(
        `INSERT INTO public.audit_logs
           (actor_professor_id, action, target_professor_id, details)
         VALUES ($1, 'ASSIGNED_INTERNSHIP_COORDINATOR', $2, $3)`,
        [hodId, professorId, JSON.stringify({ school, sessionYear: normalizedSessionYear })],
      );

      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      res.json({ success: true, studentNotificationCount });
    } catch (err) {
      if (beginAttempted && !transactionStarted) discardClient = true;
      if (commitAttempted) discardClient = true;
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
          transactionStarted = false;
        } catch (rollbackError) {
          discardClient = true;
          console.error('[POST /hod/coordinators/internship] Rollback failed:', rollbackError.message);
        }
      }
      console.error('[POST /hod/coordinators/internship] Error:', err.message);
      if (err.code === '23505' && err.constraint === 'uq_active_internship_coordinator')
        return res.status(409).json({ error: 'An active internship coordinator was assigned concurrently. Refresh the list and retry.' });
      if (err.code === '23505' && err.constraint === 'uq_active_coordinator_assignment_per_professor')
        return res.status(409).json({ error: 'A faculty member can be assigned as a coordinator for only one role and one session year.' });
      res.status(400).json({ error: err.message });
    } finally {
      client.release(discardClient ? new Error('Coordinator assignment transaction outcome is uncertain.') : undefined);
    }
  }
);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /hod/coordinators/project
// Assign a new Project Coordinator (same atomic pattern)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/hod/coordinators/project',
  requireAuth, requireRole('HOD'), requirePermission('ASSIGN_PROJECT_COORDINATOR'), requireHodIdentity,
  async (req, res) => {
    const hodId  = req.user.professorId;
    const school = req.user.school;
    const { professorId, sessionYear } = req.body ?? {};
    const normalizedSessionYear = sessionYear == null || sessionYear === ''
      ? null
      : String(sessionYear).trim();

    if (typeof professorId !== 'string' || !professorId.trim())
      return res.status(400).json({ error: 'professorId is required.' });
    if (normalizedSessionYear === null ||
        !/^\d{4}$/.test(normalizedSessionYear) ||
        Number(normalizedSessionYear) < 2000 || Number(normalizedSessionYear) > 2099)
      return res.status(400).json({ error: 'sessionYear must be a four-digit year.' });

    const client = await pool.connect();
    let transactionStarted = false;
    let beginAttempted = false;
    let commitAttempted = false;
    let discardClient = false;
    const rollbackTransaction = async () => {
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        discardClient = true;
        throw rollbackError;
      }
    };
    try {
      beginAttempted = true;
      await client.query('BEGIN');
      transactionStarted = true;
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        [`coordinator-assignment:${school}`, 'assignment'],
      );

      const { rows: hodCheck } = await client.query(
        `SELECT 1 FROM public.professor_role_assignments
          WHERE professor_id = $1 AND role_code = 'HOD' AND is_active = TRUE AND school = $2`,
        [hodId, school],
      );
      if (!hodCheck.length) {
        await rollbackTransaction();
        return res.status(403).json({ error: 'An active HOD assignment for this school is required.' });
      }

      const { rows: profRows } = await client.query(
        `SELECT school, name_of_professor FROM public.professor_login WHERE professor_id = $1`,
        [professorId],
      );
      if (!profRows.length) throw new Error('Professor not found.');
      if (profRows[0].school !== school)
        throw new Error('Professor must belong to the same school.');

      const conflict = await findCoordinatorAssignmentConflict(client, {
        school, professorId, roleCode: 'PROJECT_COORDINATOR', sessionYear: normalizedSessionYear,
      });
      if (conflict) {
        await rollbackTransaction();
        return res.status(409).json({
          error: conflict === 'year_occupied'
            ? 'To assign a new coordinator, remove the previously assigned coordinator.'
            : 'A faculty member can be assigned as a coordinator for only one role and one session year.',
        });
      }

      const { rows: assignmentRows } = await client.query(
        `INSERT INTO public.professor_role_assignments
           (professor_id, role_code, school, assigned_by, effective_from, session_year)
         VALUES ($1, 'PROJECT_COORDINATOR', $2, $3, CURRENT_DATE, $4)
         RETURNING assignment_id`,
        [professorId, school, hodId, normalizedSessionYear],
      );

      await client.query(
        `INSERT INTO public.notifications
           (recipient_professor_id, notification_type, title, message, related_role)
         VALUES ($1, 'ROLE_ASSIGNMENT',
           'Project Coordinator Assigned',
           'You have been assigned as Project Coordinator for ' || $2 || ' (Session ' || $3 || ').',
           'PROJECT_COORDINATOR')`,
        [professorId, school, normalizedSessionYear],
      );
      const studentNotificationCount = await notifyStudentCohort(client, {
        school,
        sessionYear: normalizedSessionYear,
        notificationType: 'COORDINATOR_ASSIGNED',
        title: 'Project Coordinator Assigned',
        message: `${profRows[0].name_of_professor} has been assigned as Project Coordinator for session ${normalizedSessionYear}.`,
        relatedRole: 'PROJECT_COORDINATOR',
        senderProfessorId: hodId,
        eventKey: `COORDINATOR_ASSIGNED:${assignmentRows[0].assignment_id}`,
      });

      await client.query(
        `INSERT INTO public.audit_logs
           (actor_professor_id, action, target_professor_id, details)
         VALUES ($1, 'ASSIGNED_PROJECT_COORDINATOR', $2, $3)`,
        [hodId, professorId, JSON.stringify({ school, sessionYear: normalizedSessionYear })],
      );

      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      res.json({ success: true, studentNotificationCount });
    } catch (err) {
      if (beginAttempted && !transactionStarted) discardClient = true;
      if (commitAttempted) discardClient = true;
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
          transactionStarted = false;
        } catch (rollbackError) {
          discardClient = true;
          console.error('[POST /hod/coordinators/project] Rollback failed:', rollbackError.message);
        }
      }
      console.error('[POST /hod/coordinators/project] Error:', err.message);
      if (err.code === '23505' && err.constraint === 'uq_active_project_coordinator')
        return res.status(409).json({ error: 'An active project coordinator was assigned concurrently. Refresh the list and retry.' });
      if (err.code === '23505' && err.constraint === 'uq_active_coordinator_assignment_per_professor')
        return res.status(409).json({ error: 'A faculty member can be assigned as a coordinator for only one role and one session year.' });
      res.status(400).json({ error: err.message });
    } finally {
      client.release(discardClient ? new Error('Coordinator assignment transaction outcome is uncertain.') : undefined);
    }
  }
);

// -----------------------------------------------------------------------------
// DELETE /hod/coordinators/:roleType
// HOD removes the current active coordinator for a given role.
// :roleType = 'internship' | 'project'
// Transaction: deactivate role ? notify removed professor ? audit log.
// -----------------------------------------------------------------------------
app.delete('/hod/coordinators/:roleType',
  requireAuth, requireRole('HOD'), requireHodIdentity,
  async (req, res) => {
    const hodId    = req.user.professorId;
    const school   = req.user.school;
    const roleType = req.params.roleType;
    const { sessionYear } = req.body ?? {};
    const normalizedSessionYear = sessionYear == null ? null : String(sessionYear).trim();

    const ROLE_CODE_MAP = { internship: 'INTERNSHIP_COORDINATOR', project: 'PROJECT_COORDINATOR' };
    const roleCode = ROLE_CODE_MAP[roleType];
    if (!roleCode) return res.status(400).json({ error: 'roleType must be "internship" or "project".' });
    if (!normalizedSessionYear ||
        !/^\d{4}$/.test(normalizedSessionYear) ||
        Number(normalizedSessionYear) < 2000 || Number(normalizedSessionYear) > 2099)
      return res.status(400).json({ error: 'sessionYear must be a four-digit year.' });

    const ROLE_LABEL  = { internship: 'Internship Coordinator', project: 'Project Coordinator' };
    const ACTION_CODE = { internship: 'REMOVED_INTERNSHIP_COORDINATOR', project: 'REMOVED_PROJECT_COORDINATOR' };

    const client = await pool.connect();
    let transactionStarted = false;
    let beginAttempted = false;
    let commitAttempted = false;
    let discardClient = false;
    const rollbackTransaction = async () => {
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        discardClient = true;
        throw rollbackError;
      }
    };
    try {
      beginAttempted = true;
      await client.query('BEGIN');
      transactionStarted = true;
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
        [`coordinator-assignment:${school}`, 'assignment'],
      );

      // 1. Verify HOD
      const { rows: hodCheck } = await client.query(
        `SELECT 1 FROM public.professor_role_assignments
          WHERE professor_id = $1 AND role_code = 'HOD' AND is_active = TRUE AND school = $2`,
        [hodId, school],
      );
      if (!hodCheck.length) {
        await rollbackTransaction();
        return res.status(403).json({ error: 'An active HOD assignment for this school is required.' });
      }

      // 2. Lock the active coordinator assignment for the selected session.
      const { rows: current } = await client.query(
        `SELECT assignment_id, professor_id
           FROM public.professor_role_assignments
          WHERE school = $1 AND role_code = $2
            AND session_year::text = $3 AND is_active = TRUE
          FOR UPDATE`,
        [school, roleCode, normalizedSessionYear],
      );
      if (!current.length)
        throw new Error(`No active ${ROLE_LABEL[roleType]} found for this school for year ${normalizedSessionYear}.`);

      const removedId = current[0].professor_id;

      // 3. Deactivate the selected assignment.
      await client.query(
        `UPDATE public.professor_role_assignments
            SET is_active = FALSE, effective_to = CURRENT_DATE
          WHERE assignment_id = $1`,
        [current[0].assignment_id],
      );

      // 4. Notify removed professor
      await client.query(
        `INSERT INTO public.notifications
           (recipient_professor_id, notification_type, title, message, related_role)
         VALUES ($1, 'ROLE_REMOVAL', $2, $3, $4)`,
        [
          removedId,
          ROLE_LABEL[roleType] + ' Role Removed',
          'Your ' + ROLE_LABEL[roleType] + ' role for ' + school + ' has been removed by the HOD.',
          roleCode,
        ],
      );
      const studentNotificationCount = await notifyStudentCohort(client, {
        school,
        sessionYear: normalizedSessionYear,
        notificationType: 'COORDINATOR_REMOVED',
        title: ROLE_LABEL[roleType] + ' Removed',
        message: `The ${ROLE_LABEL[roleType]} for session ${normalizedSessionYear} has been removed. Please contact your HOD for current coordination details.`,
        relatedRole: roleCode,
        senderProfessorId: hodId,
        eventKey: `COORDINATOR_REMOVED:${current[0].assignment_id}`,
      });

      // 5. Audit log
      await client.query(
        `INSERT INTO public.audit_logs
           (actor_professor_id, action, target_professor_id, details)
         VALUES ($1, $2, $3, $4)`,
        [hodId, ACTION_CODE[roleType], removedId, JSON.stringify({ school, sessionYear: normalizedSessionYear })],
      );

      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      console.log(`[DELETE /hod/coordinators/${roleType}] Removed ${removedId} from ${roleCode}`);
      res.json({ success: true, removedProfessorId: removedId, studentNotificationCount });
    } catch (err) {
      if (beginAttempted && !transactionStarted) discardClient = true;
      if (commitAttempted) discardClient = true;
      if (transactionStarted) {
        try {
          await client.query('ROLLBACK');
          transactionStarted = false;
        } catch (rollbackError) {
          discardClient = true;
          console.error(`[DELETE /hod/coordinators/${roleType}] Rollback failed:`, rollbackError.message);
        }
      }
      console.error(`[DELETE /hod/coordinators/${roleType}] Error:`, err.message);
      res.status(400).json({ error: err.message });
    } finally {
      client.release(discardClient ? new Error('Coordinator removal transaction outcome is uncertain.') : undefined);
    }
  }
);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /hod/notifications
// Returns notifications for the logged-in professor
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/hod/notifications', requireAuth, async (req, res) => {
  const professorId = req.user.professorId;
  try {
    const { rows } = await pool.query(
      `SELECT n.notification_id AS id, n.notification_type, n.title, n.message, n.related_role,
              n.is_read, n.created_at, sender.name_of_professor AS sender_name,
              file.id AS attachment_id, file.file_name AS attachment_file_name,
              file.panel_kind, file.session_year AS panel_year
         FROM public.notifications n
         LEFT JOIN public.professor_login sender ON sender.professor_id = n.sender_professor_id
         LEFT JOIN public.panel_allocation_files file ON file.id = n.attachment_id
        WHERE n.recipient_professor_id = $1
        ORDER BY n.created_at DESC
        LIMIT 50`,
      [professorId],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /hod/notifications] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch notifications.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// PATCH /hod/notifications/read-all
// Mark all notifications as read for the current user
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.patch('/hod/notifications/read-all', requireAuth, async (req, res) => {
  const professorId = req.user.professorId;
  try {
    await pool.query(
      `UPDATE public.notifications SET is_read = TRUE WHERE recipient_professor_id = $1`,
      [professorId],
    );
    res.json({ success: true });
  } catch (err) {
    console.error('[PATCH /hod/notifications/read-all] Error:', err.message);
    res.status(500).json({ error: 'Failed to mark notifications as read.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /hod/audit-logs
// Returns audit log entries for HOD's school (actions by HOD or about their school)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/hod/audit-logs', requireAuth, requireRole('HOD'), requireHodIdentity, requireHodSchoolAssignment, async (req, res) => {
  const hodId = req.user.professorId;
  try {
    const { rows } = await pool.query(
      `SELECT al.action, al.details, al.created_at,
              al.actor_professor_id, actor.name_of_professor AS actor_name,
              al.target_professor_id, target.name_of_professor AS target_name
         FROM public.audit_logs al
         LEFT JOIN public.professor_login actor  ON actor.professor_id  = al.actor_professor_id
         LEFT JOIN public.professor_login target ON target.professor_id = al.target_professor_id
        WHERE al.actor_professor_id = $1
        ORDER BY al.created_at DESC
        LIMIT 100`,
      [hodId],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /hod/audit-logs] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch audit logs.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /coordinator/assignment-info
// Returns the active coordinator's own assignment details including sessionYear
// from the professor_role_assignments table.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/coordinator/assignment-info', requireAuth, async (req, res) => {
  const professorId = typeof req.user?.professorId === 'string' ? req.user.professorId.trim() : '';
  const school = typeof req.user?.school === 'string' ? req.user.school.trim() : '';
  if (req.user?.role !== 'professor' || !professorId || !school)
    return res.status(403).json({ error: 'Only authenticated professors can view coordinator assignment information.' });
  try {
    const { rows: roleRows } = await pool.query(
      `SELECT role_code, effective_from, session_year
         FROM public.professor_role_assignments
        WHERE professor_id = $1
          AND school = $2
          AND role_code IN ('INTERNSHIP_COORDINATOR','PROJECT_COORDINATOR')
          AND is_active = TRUE
        ORDER BY effective_from DESC
        LIMIT 1`,
      [professorId, school],
    );
    if (!roleRows.length)
      return res.status(404).json({ error: 'No active coordinator role found.' });

    const { role_code, effective_from, session_year } = roleRows[0];

    const sessionYear = session_year ?? String(new Date(effective_from).getFullYear());

    res.json({ roleCode: role_code, sessionYear, effectiveFrom: effective_from });
  } catch (err) {
    console.error('[GET /coordinator/assignment-info] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch assignment info.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /professor/notifications
// Generic notification endpoint â€” any authenticated professor can call this.
// Same shape as /hod/notifications so all dashboards use one route.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function requireProfessorNotificationIdentity(req, res, next) {
  const professorId = typeof req.user?.professorId === 'string' ? req.user.professorId.trim() : '';
  if (req.user?.role !== 'professor' || !professorId)
    return res.status(403).json({ error: 'Only authenticated professors can access these notifications.' });
  req.user.professorId = professorId;
  return next();
}

app.get('/professor/notifications', requireAuth, requireProfessorNotificationIdentity, async (req, res) => {
  const professorId = req.user.professorId;
  try {
    const { rows } = await pool.query(
      `SELECT n.notification_id AS id, n.notification_type, n.title, n.message, n.related_role,
              n.is_read, n.created_at, sender.name_of_professor AS sender_name,
              file.id AS attachment_id, file.file_name AS attachment_file_name,
              file.panel_kind, file.session_year AS panel_year
         FROM public.notifications n
         LEFT JOIN public.professor_login sender ON sender.professor_id = n.sender_professor_id
         LEFT JOIN public.panel_allocation_files file ON file.id = n.attachment_id
        WHERE n.recipient_professor_id = $1
        ORDER BY n.created_at DESC
        LIMIT 50`,
      [professorId],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /professor/notifications] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch notifications.' });
  }
});

app.patch('/professor/notifications/:id/read', requireAuth, requireProfessorNotificationIdentity, async (req, res) => {
  const professorId = req.user.professorId;
  try {
    const { rowCount } = await pool.query(
      `UPDATE public.notifications
          SET is_read = TRUE
        WHERE notification_id = $1 AND recipient_professor_id = $2`,
      [req.params.id, professorId],
    );
    if (!rowCount) return res.status(404).json({ error: 'Notification not found.' });
    res.json({ success: true });
  } catch (err) {
    console.error('[PATCH /professor/notifications/:id/read] Error:', err.message);
    res.status(500).json({ error: 'Failed to mark notification as read.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /announcements
// HODs and coordinators announce to every professor and student in their school.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/announcements', requireAuth, async (req, res) => {
  const professorId = typeof req.user?.professorId === 'string' ? req.user.professorId.trim() : '';
  const authenticatedSchool = typeof req.user?.school === 'string' ? req.user.school.trim() : '';
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';

  if (req.user?.role !== 'professor' || !professorId || !authenticatedSchool)
    return res.status(403).json({ error: 'Only authenticated HODs and coordinators can publish announcements.' });

  if (!title || !message)
    return res.status(400).json({ error: 'Title and message are required.' });
  if (title.length > 255)
    return res.status(400).json({ error: 'Title must be 255 characters or fewer.' });

  const allowedRoles = ['HOD', 'INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR'];
  let client;
  let transactionStarted = false;
  let beginAttempted = false;
  let commitAttempted = false;
  let discardClient = false;
  try {
    client = await pool.connect();
    beginAttempted = true;
    await client.query('BEGIN');
    transactionStarted = true;
    const { rows: authorRoles } = await client.query(
      `SELECT pra.role_code, pra.school
         FROM public.professor_role_assignments pra
        WHERE pra.professor_id = $1
          AND pra.role_code = ANY($2::text[])
          AND pra.is_active = TRUE
          AND pra.school = $3
        ORDER BY CASE pra.role_code
          WHEN 'HOD' THEN 1
          WHEN 'PROJECT_COORDINATOR' THEN 2
          ELSE 3
        END`,
      [professorId, allowedRoles, authenticatedSchool],
    );
    if (!authorRoles.length) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return res.status(403).json({ error: 'Only HODs and coordinators can publish announcements.' });
    }

    const roleCode = authorRoles[0].role_code;
    const school = authorRoles[0].school;
    const { rowCount } = await client.query(
      `INSERT INTO public.notifications
         (recipient_professor_id, notification_type, title, message, related_role, sender_professor_id)
       SELECT professor_id, 'ANNOUNCEMENT', $1, $2, $3, $4
         FROM public.professor_login
        WHERE school = $5`,
      [title, message, roleCode, professorId, school],
    );
    const { rowCount: studentRecipients } = await client.query(
      `INSERT INTO public.notifications
         (recipient_student_entry_number, notification_type, title, message, related_role, sender_professor_id)
       SELECT entry_number, 'ANNOUNCEMENT', $1, $2, $3, $4
         FROM public.student_login
        WHERE school = $5`,
      [title, message, roleCode, professorId, school],
    );
    commitAttempted = true;
    await client.query('COMMIT');
    transactionStarted = false;
    res.status(201).json({ success: true, recipients: rowCount, studentRecipients });
  } catch (err) {
    if (beginAttempted && !transactionStarted) discardClient = true;
    if (commitAttempted) discardClient = true;
    if (client && transactionStarted) {
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        discardClient = true;
        console.error('[POST /announcements] Rollback failed:', rollbackError.message);
      }
    }
    console.error('[POST /announcements] Error:', err.message);
    return res.status(500).json({ error: 'Failed to publish announcement.' });
  } finally {
    client?.release(discardClient ? new Error('Announcement transaction outcome is uncertain.') : undefined);
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// PATCH /professor/notifications/read-all
// Mark all notifications as read for the current professor.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.patch('/professor/notifications/read-all', requireAuth, requireProfessorNotificationIdentity, async (req, res) => {
  const professorId = req.user.professorId;
  try {
    await pool.query(
      `UPDATE public.notifications SET is_read = TRUE WHERE recipient_professor_id = $1`,
      [professorId],
    );
    res.json({ success: true });
  } catch (err) {
    console.error('[PATCH /professor/notifications/read-all] Error:', err.message);
    res.status(500).json({ error: 'Failed to mark as read.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /project-schedule/notify
// Legacy compatibility endpoint: notify the coordinator's school audience.
// HODs and coordinators are included through their professor_login school row.
// Body: { year, eventId, eventLabel, eventDate }
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/project-schedule/notify',
  requireAuth,
  requireProjectCoordinatorIdentity,
  requirePermission('MANAGE_PROJECT_SUBMISSIONS'),
  requireProjectScheduleYear,
  async (req, res) => {
  const { eventLabel, eventDate, eventId } = req.body ?? {};
  const year = req.projectArchiveYear;
  const { professorId: coordinatorId, school } = req.projectCoordinatorIdentity;

  if (!/^\d{4}$/.test(String(year ?? '')) || typeof eventLabel !== 'string' || !eventLabel.trim())
    return res.status(400).json({ error: 'A valid year and eventLabel are required.' });
  if (eventDate) {
    const parsedDate = typeof eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(eventDate)
      ? new Date(`${eventDate}T00:00:00.000Z`)
      : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== eventDate)
      return res.status(400).json({ error: 'eventDate must be a valid YYYY-MM-DD date.' });
  }
  if (typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(eventId))
    return res.status(400).json({ error: 'A valid eventId is required.' });

  let client;
  let beginAttempted = false;
  let transactionStarted = false;
  let commitAttempted = false;
  let rollbackAttempted = false;
  let discardClient = false;
  let eligibleCount = null;
  const rollbackTransaction = async () => {
    rollbackAttempted = true;
    try {
      await client.query('ROLLBACK');
      transactionStarted = false;
    } catch (rollbackError) {
      discardClient = true;
      transactionStarted = false;
      throw rollbackError;
    }
  };
  try {
    client = await pool.connect();
    beginAttempted = true;
    await client.query('BEGIN');
    transactionStarted = true;

    const { rows: assignmentRows } = await client.query(
      `SELECT 1
         FROM public.professor_role_assignments
        WHERE professor_id = $1
          AND school = $2
          AND role_code = 'PROJECT_COORDINATOR'
          AND is_active = TRUE
          AND (session_year IS NULL OR session_year::text = $3)
        LIMIT 1
        FOR SHARE`,
      [coordinatorId, school, year],
    );
    if (!assignmentRows.length) {
      await rollbackTransaction();
      return res.status(403).json({ error: `You are not assigned as Project Coordinator for ${year}.` });
    }

    const dateStr = eventDate
      ? new Date(`${eventDate}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
      : 'TBA';

    const title = `Project Schedule: ${eventLabel.trim()}`;
    const message = `The date for "${eventLabel.trim()}" for session ${year} has been set to ${dateStr}. Please plan accordingly.`;
    // Keep retries for the same legacy event idempotent when its label or date changes.
    const eventKey = `PROJECT_SCHEDULE:${createHash('sha256')
      .update(JSON.stringify([school, year, eventId]))
      .digest('hex')}`;

    // D2: no professor unique index is guaranteed, so serialize on the event key and guard with NOT EXISTS.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [eventKey]);
    const { rows: [professorResult] } = await client.query(
      `WITH eligible AS (
         SELECT professor.professor_id
           FROM public.professor_login professor
          WHERE professor.school = $5
            AND (
              NOT EXISTS (
                SELECT 1 FROM public.professor_role_assignments scoped_role
                 WHERE scoped_role.professor_id = professor.professor_id
                   AND scoped_role.role_code IN ('PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR', 'HOD')
              )
              OR EXISTS (
                SELECT 1 FROM public.professor_role_assignments active_role
                 WHERE active_role.professor_id = professor.professor_id
                   AND active_role.school = $5
                   AND active_role.role_code IN ('PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR', 'HOD')
                   AND active_role.is_active = TRUE
                   AND (active_role.session_year IS NULL OR active_role.session_year::text = $6)
              )
            )
       ), inserted AS (
         INSERT INTO public.notifications
           (recipient_professor_id, notification_type, title, message, related_role, sender_professor_id, event_key)
         SELECT eligible.professor_id, 'SCHEDULE_PUBLISHED', $1, $2, 'PROJECT_COORDINATOR', $3, $4::varchar
           FROM eligible
          WHERE NOT EXISTS (
            SELECT 1 FROM public.notifications existing
             WHERE existing.recipient_professor_id = eligible.professor_id
               AND existing.event_key = $4::varchar
          )
         RETURNING notification_id
       )
       SELECT (SELECT COUNT(*) FROM eligible)::int AS eligible, (SELECT COUNT(*) FROM inserted)::int AS inserted`,
      [title, message, coordinatorId, eventKey, school, String(year)],
    );
    eligibleCount = professorResult.eligible;
    const { rows: [studentResult] } = await client.query(
      `WITH eligible AS (
         SELECT entry_number FROM public.student_login WHERE school = $5 AND year = $6
       ), inserted AS (
         INSERT INTO public.notifications
           (recipient_student_entry_number, notification_type, title, message, related_role, sender_professor_id, event_key)
         SELECT entry_number, 'SCHEDULE_PUBLISHED', $1, $2, 'PROJECT_COORDINATOR', $3, $4
           FROM eligible
         ON CONFLICT (recipient_student_entry_number, event_key)
           WHERE recipient_student_entry_number IS NOT NULL AND event_key IS NOT NULL
         DO NOTHING
         RETURNING notification_id
       )
       SELECT (SELECT COUNT(*) FROM eligible)::int AS eligible, (SELECT COUNT(*) FROM inserted)::int AS inserted`,
      [title, message, coordinatorId, eventKey, school, Number(year)],
    );
    eligibleCount += studentResult.eligible;

    commitAttempted = true;
    await client.query('COMMIT');
    transactionStarted = false;
    const notifiedCount = studentResult.inserted + professorResult.inserted;
    const skippedCount = eligibleCount - notifiedCount;
    console.log(`[POST /project-schedule/notify] Sent ${notifiedCount} notifications to the school audience for session ${year}`);
    res.json({
      success: true,
      notifiedCount,
      studentCount: studentResult.inserted,
      professorCount: professorResult.inserted,
      eligibleCount,
      skippedCount,
      failedCount: 0,
    });
  } catch (err) {
    if (commitAttempted || (beginAttempted && !transactionStarted && !rollbackAttempted))
      discardClient = true;
    if (transactionStarted && client && !commitAttempted && !rollbackAttempted) {
      try {
        await rollbackTransaction();
      } catch (rollbackError) {
        discardClient = true;
        console.error('[POST /project-schedule/notify] Rollback failed:', rollbackError.message);
      }
    }
    console.error('[POST /project-schedule/notify] Error:', err.code ?? 'no SQLSTATE', err.message);
    // Nothing was committed, so every eligible recipient counts as failed (unknown before the audience query).
    res.status(500).json({
      error: 'Project schedule notifications could not be sent and nothing was delivered. The dates you entered are kept; please try again, and contact an administrator if it keeps failing.',
      code: 'NOTIFICATION_DELIVERY_FAILED',
      notifiedCount: 0,
      eligibleCount,
      failedCount: eligibleCount ?? 0,
    });
  } finally {
    client?.release(discardClient ? new Error('Project schedule notification transaction outcome is uncertain.') : undefined);
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /faculty/list
// Returns all professors for the drag-drop guide preference list in Form-I
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/faculty/list', requireAuth, async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT professor_id, name_of_professor, designation, school
         FROM public.professor_login
        ORDER BY name_of_professor ASC`,
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /faculty/list] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch faculty list.' });
  }
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /health
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /project-form1/window
// Project Coordinator creates a typed Project form window in public.submission.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/project-form1/window',
  requireAuth,
  requirePermission('MANAGE_PROJECT_FORMS'),
  requireCoordinatorWindowAssignment('PROJECT_COORDINATOR', 'MANAGE_PROJECT_FORMS', req => req.body?.sessionYear),
  async (req, res) => {
  const { startDate, endDate, sessionYear, formType = 'FORM1' } = req.body ?? {};
  const { professorId: coordinatorId, year: parsedSessionYear } = req.coordinatorWindow;

  if (!startDate || !endDate)
    return res.status(400).json({ error: 'startDate, endDate, and sessionYear are required.' });
  if (new Date(endDate) < new Date(startDate))
    return res.status(400).json({ error: 'End date must be on or after the start date.' });
  if (!['FORM1', 'FORM2'].includes(formType))
    return res.status(400).json({ error: 'formType must be "FORM1" or "FORM2".' });

  try {
    let rows;
    if (formType === 'FORM1') {
      const client = await pool.connect();
      let transactionStarted = false;
      try {
        await client.query('BEGIN');
        transactionStarted = true;
        await acquireProjectForm1EligibilityLock(client, req.user.school, parsedSessionYear);
        if (await projectPanelBatchExists(client, req.coordinatorWindow.school, parsedSessionYear)) {
          await client.query('ROLLBACK');
          transactionStarted = false;
          const batch = await getProjectPanelBatchSummary(client, req.coordinatorWindow.school, parsedSessionYear);
          return res.status(409).json({
            error: 'A Project panel batch already exists for this school and year; no new Form-1 window can be opened.',
            batch: batch && { id: batch.id, status: batch.status, panelCount: batch.panelCount, studentCount: batch.studentCount },
          });
        }
        ({ rows } = await client.query(
          `INSERT INTO public.submission
             (professor_id, year, type, form_type, start_date, end_date)
           VALUES ($1, $2, 'Project', $3, $4, $5)
           RETURNING submission_id AS id`,
          [coordinatorId, parsedSessionYear, formType, startDate, endDate],
        ));
        await client.query('COMMIT');
        transactionStarted = false;
      } catch (err) {
        if (transactionStarted) await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    } else {
      ({ rows } = await pool.query(
        `INSERT INTO public.submission
           (professor_id, year, type, form_type, start_date, end_date)
         VALUES ($1, $2, 'Project', $3, $4, $5)
         RETURNING submission_id AS id`,
        [coordinatorId, parsedSessionYear, formType, startDate, endDate],
      ));
    }
    res.status(201).json({ success: true, windowId: rows[0].id });
  } catch (err) {
    console.error('[POST /project-form1/window] Error:', err.message);
    res.status(500).json({ error: 'Failed to create form window.' });
  }
});

// GET /student/projects/past
// Project archive rows are normalized from the Form-II records without exposing
// unrelated submission columns to the client.
app.get('/student/projects/past', requireAuth, requireStudent, requireStudentSchool, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `WITH candidate AS (
         SELECT to_jsonb(submission) AS record
           FROM public.project_submission_form2 submission
       )
       SELECT record
         FROM candidate
        WHERE COALESCE(
                NULLIF(BTRIM(record->>'school'), ''),
                NULLIF(BTRIM(record->>'school_name'), '')
              ) = $1`,
      [req.user.school.trim()],
    );
    const { data, years } = normalizeProjectArchiveRows(rows);
    res.json({ data, years });
  } catch (err) {
    console.error('[GET /student/projects/past] Error:', err.message);
    res.status(500).json({ error: 'Failed to fetch archived projects.' });
  }
});

app.get('/project-coordinator/projects/past',
  requireAuth,
  requireProjectCoordinatorIdentity,
  requirePermission('MANAGE_PROJECT_SUBMISSIONS'),
  requireProjectArchiveYear,
  requireActiveProjectCoordinatorAssignment,
  async (req, res) => {
    try {
      const { rows } = await pool.query(
        `WITH candidate AS (
           SELECT to_jsonb(submission) AS record
             FROM public.project_submission_form2 submission
         ),
         normalized AS (
           SELECT record,
                  COALESCE(
                    NULLIF(BTRIM(record->>'school'), ''),
                    NULLIF(BTRIM(record->>'school_name'), '')
                  ) AS archive_school,
                  COALESCE(
                    NULLIF(BTRIM(record->>'academic_session'), ''),
                    NULLIF(BTRIM(record->>'session_year'), ''),
                    NULLIF(BTRIM(record->>'year'), ''),
                    NULLIF(BTRIM(record->>'academic_year'), '')
                  ) AS archive_year
             FROM candidate
         )
         SELECT record
           FROM normalized
          WHERE archive_school = $1
            AND SUBSTRING(archive_year FROM '^[[:space:]]*([0-9]{4})') = $2`,
        [req.projectCoordinatorIdentity.school, req.projectArchiveYear],
      );
      const { data } = normalizeProjectArchiveRows(rows);
      res.json({ data });
    } catch (err) {
      console.error('[GET /project-coordinator/projects/past] Error:', err.message);
      res.status(500).json({ error: 'Failed to fetch project submissions.' });
    }
  },
);

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// POST /project-form1/submit
// Student submits Form-I. Stores in public.project_submission_form1.
//
// Base DDL: server/migrations/00000_bootstrap_project_workflow_tables.sql
//   CREATE TABLE IF NOT EXISTS public.project_submission_form1 (
//     id                   SERIAL       PRIMARY KEY,
//     window_id            INT,         -- public.submission.submission_id (Project FORM1)
//     entry_number         VARCHAR(20)  NOT NULL,
//     name                 VARCHAR(150) NOT NULL,
//     project_title        VARCHAR(255) NOT NULL,
//     description          TEXT,
//     project_area         VARCHAR(150),
//     session_year         INT          NOT NULL,
//     team_name            VARCHAR(150),
//     num_members          VARCHAR(10)  NOT NULL DEFAULT 'None',
//     member2_name         VARCHAR(150),
//     member2_entry        VARCHAR(20),
//     member3_name         VARCHAR(150),
//     member3_entry        VARCHAR(20),
//     faculty_preferences  JSONB,
//     submitted_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.post('/project-form1/submit', requireAuth, requireStudent, (_req, res) => {
  res.status(410).json({ error: 'This legacy Form-I endpoint is retired. Use the team-based project submission workflow.' });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// GET /project-form1/submissions?year=
// Returns all Form-I submissions for a given session year (coordinator view)
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/project-form1/submissions',
  requireAuth,
  requireProjectCoordinatorIdentity,
  requirePermission('MANAGE_PROJECT_SUBMISSIONS'),
  requireProjectForm1SubmissionsYear,
  requireActiveProjectCoordinatorAssignment,
  async (req, res) => {
  const year = Number(req.projectArchiveYear);
  const school = req.projectCoordinatorIdentity.school;
  try {
    const { rows } = await pool.query(
      `SELECT submission.id, submission.entry_number, submission.name, submission.project_title,
              submission.project_area, submission.session_year, submission.team_name,
              submission.num_members, submission.member2_name, submission.member2_entry,
              submission.faculty_preferences,
              submission.submitted_at, submission.submission_status,
              COALESCE(
                (SELECT json_agg(
                          json_build_object('entryNumber', m.entry_number, 'name', COALESCE(m.student_name, ''))
                          ORDER BY m.entry_number)
                   FROM public.project_mentor_team_members m
                  WHERE m.team_id = submission.team_id),
                (SELECT json_agg(
                          json_build_object('entryNumber', f.entry, 'name', COALESCE(f.member_name, ''))
                          ORDER BY f.ord)
                   FROM (VALUES
                          (1, submission.entry_number::text, submission.name::text),
                          (2, NULLIF(btrim(submission.member2_entry::text), ''), submission.member2_name::text)
                        ) AS f(ord, entry, member_name)
                  WHERE f.entry IS NOT NULL),
                '[]'::json
              ) AS members
         FROM public.project_submission_form1 submission
        WHERE submission.session_year::text = $1::text
          AND EXISTS (
            SELECT 1
              FROM public.student_login student
             WHERE upper(btrim(student.entry_number)) = upper(btrim(submission.entry_number))
               AND student.school = $2
          )
        ORDER BY submission.submitted_at DESC`,
      [year, school],
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('[GET /project-form1/submissions] Error:', err.message);
    if (isSchemaMissingError(err)) {
      return res.status(503).json({
        error: 'Project submissions are unavailable: schema migration pending (a pending database update must be applied by an administrator).',
        code: 'SCHEMA_MIGRATION_PENDING',
      });
    }
    res.status(500).json({ error: 'Failed to fetch submissions.' });
  }
  },
);

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// PHASE 22â€“31: SCHEMA REFERENCE (run each block once against the DB)
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

// â”€â”€â”€ Phase 22: Internship Schedule â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.internship_schedule (
//     id              BIGSERIAL    PRIMARY KEY,
//     coordinator_id  VARCHAR(10)  NOT NULL REFERENCES public.professor_login(professor_id),
//     school          VARCHAR(100) NOT NULL,
//     year            INT          NOT NULL,
//     title           VARCHAR(255) NOT NULL,
//     description     TEXT,
//     status          VARCHAR(20)  NOT NULL DEFAULT 'DRAFT',  -- DRAFT | PUBLISHED
//     created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     published_at    TIMESTAMPTZ
//   );
//
//   CREATE TABLE IF NOT EXISTS public.internship_schedule_events (
//     id              BIGSERIAL    PRIMARY KEY,
//     schedule_id     BIGINT       NOT NULL REFERENCES public.internship_schedule(id) ON DELETE CASCADE,
//     event_name      VARCHAR(255) NOT NULL,   -- e.g. 'Form Submission', 'Report Deadline'
//     event_type      VARCHAR(50)  NOT NULL,   -- FORM_SUBMISSION | REPORT_SUBMISSION | EVALUATION
//     deadline        DATE         NOT NULL,
//     description     TEXT,
//     created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );

// â”€â”€â”€ Phase 23: Project Schedule â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.project_schedule (
//     id              BIGSERIAL    PRIMARY KEY,
//     coordinator_id  VARCHAR(10)  NOT NULL REFERENCES public.professor_login(professor_id),
//     school          VARCHAR(100) NOT NULL,
//     year            INT          NOT NULL,
//     title           VARCHAR(255) NOT NULL,
//     description     TEXT,
//     status          VARCHAR(20)  NOT NULL DEFAULT 'DRAFT',  -- DRAFT | PUBLISHED
//     created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     published_at    TIMESTAMPTZ
//   );
//
//   CREATE TABLE IF NOT EXISTS public.project_schedule_milestones (
//     id              BIGSERIAL    PRIMARY KEY,
//     schedule_id     BIGINT       NOT NULL REFERENCES public.project_schedule(id) ON DELETE CASCADE,
//     milestone_name  VARCHAR(255) NOT NULL,   -- e.g. 'Proposal Submission', 'Final Viva'
//     milestone_type  VARCHAR(50)  NOT NULL,   -- PROPOSAL | REPORT | PRESENTATION | VIVA
//     deadline        DATE         NOT NULL,
//     description     TEXT,
//     created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );

// â”€â”€â”€ Phase 24: Students â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//   (This table is already student_login â€” reference it directly.
//    These columns are what is expected to exist.)
//
//   student_login expected columns:
//     entry_number  VARCHAR(20)  PRIMARY KEY
//     name          VARCHAR(150) NOT NULL
//     college_email VARCHAR(150) NOT NULL
//     password      TEXT         NOT NULL
//     school        VARCHAR(100) NOT NULL
//
//   No separate students table needed; student_login IS the source of truth.

// â”€â”€â”€ Phase 25: Internship Forms â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.internship_forms (
//     id              BIGSERIAL    PRIMARY KEY,
//     schedule_id     BIGINT       REFERENCES public.internship_schedule(id),
//     entry_number    VARCHAR(20)  NOT NULL REFERENCES public.student_login(entry_number),
//     company_name    VARCHAR(255) NOT NULL,
//     location        VARCHAR(255),
//     start_date      DATE         NOT NULL,
//     end_date        DATE         NOT NULL,
//     guide_name      VARCHAR(150),
//     guide_email     VARCHAR(150),
//     internship_area VARCHAR(150),
//     submitted_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     status          VARCHAR(20)  NOT NULL DEFAULT 'SUBMITTED'  -- SUBMITTED | VERIFIED
//   );

// â”€â”€â”€ Phase 26: Internship Reports â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.internship_reports (
//     id              BIGSERIAL    PRIMARY KEY,
//     schedule_id     BIGINT       REFERENCES public.internship_schedule(id),
//     entry_number    VARCHAR(20)  NOT NULL REFERENCES public.student_login(entry_number),
//     file_path       TEXT         NOT NULL,   -- relative URL served from /uploads/
//     file_type       VARCHAR(20)  NOT NULL DEFAULT 'pdf',
//     submission_date TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     status          VARCHAR(20)  NOT NULL DEFAULT 'SUBMITTED',  -- SUBMITTED | LATE | ACCEPTED | REJECTED
//     remarks         TEXT
//   );

// â”€â”€â”€ Phase 27: Internship Evaluations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.internship_evaluations (
//     id              BIGSERIAL    PRIMARY KEY,
//     schedule_id     BIGINT       REFERENCES public.internship_schedule(id),
//     entry_number    VARCHAR(20)  NOT NULL REFERENCES public.student_login(entry_number),
//     evaluator_id    VARCHAR(10)  NOT NULL REFERENCES public.professor_login(professor_id),
//     marks           NUMERIC(5,2),
//     max_marks       NUMERIC(5,2) NOT NULL DEFAULT 50,
//     feedback        TEXT,
//     evaluation_type VARCHAR(20)  NOT NULL DEFAULT 'REPORT',  -- REPORT | VIVA
//     evaluated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );

// â”€â”€â”€ Phase 28: Project Teams â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.project_teams (
//     id              BIGSERIAL    PRIMARY KEY,
//     schedule_id     BIGINT       REFERENCES public.project_schedule(id),
//     team_name       VARCHAR(150) NOT NULL,
//     school          VARCHAR(100) NOT NULL,
//     year            INT          NOT NULL,
//     status          VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',  -- ACTIVE | SUBMITTED | EVALUATED
//     created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );
//
//   CREATE TABLE IF NOT EXISTS public.project_team_members (
//     id              BIGSERIAL    PRIMARY KEY,
//     team_id         BIGINT       NOT NULL REFERENCES public.project_teams(id) ON DELETE CASCADE,
//     entry_number    VARCHAR(20)  NOT NULL REFERENCES public.student_login(entry_number),
//     is_leader       BOOLEAN      NOT NULL DEFAULT FALSE,
//     joined_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     UNIQUE (team_id, entry_number)
//   );

// â”€â”€â”€ Phase 29: Project Guides â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.project_guides (
//     id              BIGSERIAL    PRIMARY KEY,
//     team_id         BIGINT       NOT NULL REFERENCES public.project_teams(id) ON DELETE CASCADE,
//     professor_id    VARCHAR(10)  NOT NULL REFERENCES public.professor_login(professor_id),
//     assigned_by     VARCHAR(10)  NOT NULL,   -- coordinator's professor_id
//     assigned_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
//     UNIQUE (team_id, professor_id)
//   );

// â”€â”€â”€ Phase 30: Project Submissions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.project_proposals (
//     id              BIGSERIAL    PRIMARY KEY,
//     team_id         BIGINT       NOT NULL REFERENCES public.project_teams(id),
//     file_path       TEXT         NOT NULL,
//     submitted_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     status          VARCHAR(20)  NOT NULL DEFAULT 'PENDING',  -- PENDING | APPROVED | REJECTED
//     reviewed_by     VARCHAR(10)  REFERENCES public.professor_login(professor_id),
//     review_remarks  TEXT
//   );
//
//   CREATE TABLE IF NOT EXISTS public.project_reports (
//     id              BIGSERIAL    PRIMARY KEY,
//     team_id         BIGINT       NOT NULL REFERENCES public.project_teams(id),
//     file_path       TEXT         NOT NULL,
//     submission_type VARCHAR(20)  NOT NULL DEFAULT 'FINAL',  -- MID | FINAL
//     submitted_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     status          VARCHAR(20)  NOT NULL DEFAULT 'SUBMITTED'
//   );
//
//   CREATE TABLE IF NOT EXISTS public.project_presentations (
//     id              BIGSERIAL    PRIMARY KEY,
//     team_id         BIGINT       NOT NULL REFERENCES public.project_teams(id),
//     file_path       TEXT         NOT NULL,
//     presented_at    TIMESTAMPTZ,
//     submitted_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
//     status          VARCHAR(20)  NOT NULL DEFAULT 'SUBMITTED'
//   );

// â”€â”€â”€ Phase 31: Project Evaluations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
//
//   CREATE TABLE IF NOT EXISTS public.project_evaluations (
//     id              BIGSERIAL    PRIMARY KEY,
//     team_id         BIGINT       NOT NULL REFERENCES public.project_teams(id),
//     evaluator_id    VARCHAR(10)  NOT NULL REFERENCES public.professor_login(professor_id),
//     evaluation_type VARCHAR(20)  NOT NULL,   -- VIVA | PRESENTATION | REPORT
//     marks           NUMERIC(5,2),
//     max_marks       NUMERIC(5,2) NOT NULL DEFAULT 50,
//     feedback        TEXT,
//     evaluated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
//   );

// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•
// PLACEHOLDER API ROUTES (Phases 22â€“31)
// Returning 501 Not Implemented until the corresponding phase is built.
// Replace the handler body with real logic when implementing each phase.
// â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•â•

const notImplemented = (_req, res) =>
  res.status(501).json({ error: 'Not implemented yet â€” coming in a future phase.' });

function requireInternshipExportIdentity(permission) {
  return (req, res, next) => {
    const user = req.user;
    const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
    const school = typeof user?.school === 'string' ? user.school.trim() : '';
    if (user?.role !== 'professor' || !professorId || !school ||
        !Array.isArray(user.roles) || !user.roles.includes('INTERNSHIP_COORDINATOR') ||
        !Array.isArray(user.permissions) || !user.permissions.includes(permission)) {
      return res.status(403).json({ error: 'Only authorized internship coordinators can download this report.' });
    }
    req.internshipCoordinatorIdentity = { professorId, school };
    return next();
  };
}

function sendCsv(res, filename, headers, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('X-Export-Row-Count', String(rows.length));
  return res.status(200).send(toCsv(headers, rows));
}

function registerInternshipCsvDownload(pathname, permission, headers, filenamePrefix) {
  app.get(pathname,
    requireAuth,
    requireInternshipExportIdentity(permission),
    requireInternshipSubmissionYear,
    requireActiveInternshipCoordinatorAssignment,
    async (req, res) => {
      const { professorId, school } = req.internshipCoordinatorIdentity;
      const year = req.internshipSubmissionYear;
      try {
        const { rows } = await pool.query(
          `SELECT submission.entry_number, submission.name, submission.title_of_work
             FROM public.internship_submission_form2 submission
            WHERE submission.session_year = $1
              AND EXISTS (
                SELECT 1
                  FROM public.student_login student
                 WHERE upper(btrim(student.entry_number)) = upper(btrim(submission.entry_number))
                   AND student.school = $2
              )
            ORDER BY submission.name ASC, submission.entry_number ASC`,
          [year, school],
        );
        return sendCsv(res, `${filenamePrefix}-${year}.csv`, headers,
          rows.map((row, index) => [index + 1, row.entry_number, row.name, row.title_of_work, '']));
      } catch (error) {
        console.error(`[${pathname}] CSV query failed for coordinator ${professorId}:`, error.message);
        if (isSchemaMissingError(error)) return sendSchemaMigrationPending(res);
        return res.status(500).json({ error: 'Unable to generate the requested CSV download.' });
      }
    },
  );
}

registerInternshipCsvDownload('/internship-attendance', 'DOWNLOAD_INTERNSHIP_ATTENDANCE', internshipAttendanceHeaders, 'internship-attendance');
registerInternshipCsvDownload('/internship-marksheet', 'DOWNLOAD_INTERNSHIP_MARKSHEET', internshipMarksheetHeaders, 'internship-marksheet');

function registerProjectCsvDownload(pathname, permission, headers, filenamePrefix) {
  app.get(pathname,
    requireAuth,
    requireProjectCoordinatorIdentity,
    requirePermission(permission),
    requireProjectArchiveYear,
    requireActiveProjectCoordinatorAssignment,
    async (req, res) => {
      const { professorId, school } = req.projectCoordinatorIdentity;
      const year = Number(req.projectArchiveYear);
      try {
        const { rows } = await pool.query(
          `SELECT team.id::text AS team_id, submission.project_title, submission.description,
                  team.group_id AS team_name,
                  COALESCE(
                    json_agg(json_build_object(
                      'member_name', member.student_name,
                      'entry_number', member.entry_number
                    ) ORDER BY member.member_order) FILTER (WHERE member.entry_number IS NOT NULL),
                    '[]'::json
                  ) AS members
             FROM public.project_submission_form1 submission
             JOIN public.project_mentor_teams team ON team.id = submission.team_id
             LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
            WHERE submission.submission_status = 'ALLOCATED'
              AND team.school = $1 AND team.academic_session = $2
              AND submission.session_year = $2
            GROUP BY submission.id, team.id
            ORDER BY team.group_id ASC, team.id ASC`,
          [school, year],
        );
        return sendCsv(res, `${filenamePrefix}-${year}.csv`, headers,
          rows.map((row, index) => [index + 1, row.team_id, row.project_title, row.description,
            row.team_name, projectMemberCell(row.members), '']));
      } catch (error) {
        console.error(`[${pathname}] CSV query failed for coordinator ${professorId}:`, error.message);
        return res.status(500).json({ error: 'Unable to generate the requested CSV download.' });
      }
    },
  );
}

registerProjectCsvDownload('/project-attendance', 'DOWNLOAD_PROJECT_ATTENDANCE', projectAttendanceHeaders, 'project-attendance');
registerProjectCsvDownload('/project-marksheet', 'DOWNLOAD_PROJECT_MARKSHEET', projectMarksheetHeaders, 'project-marksheet');

// â”€â”€ Phase 22/23: Schedules â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/internship-schedule',         requireAuth, notImplemented);
app.post('/internship-schedule',        requireAuth, requirePermission('CREATE_INTERNSHIP_SCHEDULE'), notImplemented);
app.patch('/internship-schedule/:id',   requireAuth, requirePermission('EDIT_INTERNSHIP_SCHEDULE'),   notImplemented);
app.post('/internship-schedule/:id/publish', requireAuth, requirePermission('PUBLISH_INTERNSHIP_SCHEDULE'), notImplemented);

registerProjectFormPublicationRoutes(app, { pool, requireAuth });

registerProjectScheduleRoutes(app, {
  pool,
  requireAuth,
  requireProjectCoordinatorIdentity,
  requirePermission,
  requireActiveProjectCoordinatorAssignment,
});

// â”€â”€ Phase 25: Internship Forms â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/internship-forms',            requireAuth, notImplemented);
app.post('/internship-forms',           requireAuth, notImplemented);

// â”€â”€ Phase 26: Internship Reports â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/internship-reports',          requireAuth, notImplemented);
app.post('/internship-reports',         requireAuth, notImplemented);

// â”€â”€ Phase 27: Internship Evaluations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/internship-evaluations',      requireAuth, requirePermission('EVALUATE_INTERNSHIP'), notImplemented);
app.post('/internship-evaluations',     requireAuth, requirePermission('EVALUATE_INTERNSHIP'), notImplemented);

// â”€â”€ Phase 28/29: Project Teams & Guides â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/project-teams',               requireAuth, notImplemented);
app.post('/project-teams',              requireAuth, requirePermission('MANAGE_PROJECT_TEAMS'), notImplemented);
app.post('/project-teams/:id/members',  requireAuth, requirePermission('MANAGE_PROJECT_TEAMS'), notImplemented);
app.delete('/project-teams/:id/members/:entry', requireAuth, requirePermission('MANAGE_PROJECT_TEAMS'), notImplemented);


// â”€â”€ Phase 30: Project Submissions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/project-proposals',           requireAuth, notImplemented);
app.post('/project-proposals',          requireAuth, notImplemented);
app.patch('/project-proposals/:id',     requireAuth, requirePermission('MANAGE_PROJECT_SUBMISSIONS'), notImplemented);

app.get('/project-reports',             requireAuth, notImplemented);
app.post('/project-reports',            requireAuth, notImplemented);

app.get('/project-presentations',       requireAuth, notImplemented);
app.post('/project-presentations',      requireAuth, notImplemented);

// â”€â”€ Phase 31: Project Evaluations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.get('/project-evaluations',         requireAuth, requirePermission('EVALUATE_PROJECT'), notImplemented);
app.post('/project-evaluations',        requireAuth, requirePermission('EVALUATE_PROJECT'), notImplemented);

registerPanelManagementRoutes(app, { pool, requireAuth });
registerProjectPanelBatchRoutes(app, { pool, requireAuth, requirePermission, requireCoordinatorWindowAssignment });
registerProjectMentorRoutes(app, { pool, requireAuth, requireStudent });
registerBestProjectRoutes(app, { pool, requireAuth, requireStudent });

// â”€â”€â”€ Graceful shutdown â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Stop the capacity monitor when the process exits so background timers
// and pending async operations do not keep Node alive unexpectedly.
function gracefulShutdown(signal) {
  certificateStorageCapacity.stop()
    .catch(() => {})
    .finally(() => {
      // Other owners (e.g. Vite) already received this signal and own exit.
      // With none left, re-raise so the default termination still happens.
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    });
}
if (process.env.NODE_ENV !== 'test') {
  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT',  () => gracefulShutdown('SIGINT'));
}

// Export for Vite middleware â€” do NOT call app.listen() here.
export {
  app,
  certificateStorage,
  certificateStorageCapacity,
  certificateUploadAdmissionMiddleware,
  isAllowedCertificateFile,
  pool,
  studentCertificateUploadLimiter,
};
