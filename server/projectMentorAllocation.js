import { acquireProjectForm1EligibilityLock } from './projectForm1Eligibility.js';

const ENTRY_NUMBER_RE = /^(\d{2})([A-Z]{2,6})(\d{3,5})$/;
// Single-step Form-I requires exactly this many ranked, distinct professor_login faculty.
export const MAX_PREFERENCES = 10;
// The legacy two-step routes (team create, then submission) keep their 1 to 3 domain-filtered
// preferences until the Form-I page stops calling them (task 7).
const LEGACY_MAX_PREFERENCES = 3;
const MAX_TEAMS_PER_PROFESSOR = 4;

export function normalizeEntry(value) {
  return String(value ?? '').trim().toUpperCase();
}

export function entryNotInSchoolMessage(entries) {
  const list = [...new Set(entries)];
  if (list.length === 0) return 'Every team member must be a student in your school.';
  return `Every team member must be a student in your school. Not found or from another school: ${list.join(', ')}.`;
}

function isValidSession(value) {
  const session = Number(value);
  return Number.isInteger(session) && session >= 2000 && session <= 2099;
}

export function parseEntryNumber(value) {
  if (typeof value !== 'string') return null;
  const match = ENTRY_NUMBER_RE.exec(value.trim().toUpperCase());
  if (!match) return null;
  return {
    entryNumber: value.trim().toUpperCase(),
    admissionYear: 2000 + Number(match[1]),
    degree: match[2],
    rollNumber: Number(match[3]),
    rollText: match[3],
  };
}

export function extractDomains(value) {
  return [...new Set(String(value ?? '')
    .split(',')
    .map(domain => domain.trim())
    .filter(Boolean))];
}

function normalizePreferences(value) {
  let preferences = value;
  if (typeof preferences === 'string') {
    try {
      preferences = JSON.parse(preferences);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(preferences)) return [];
  return preferences
    .map((item, index) => {
      if (typeof item === 'string') return { professorId: item, rank: index + 1 };
      return {
        professorId: item?.professorId ?? item?.professor_id ?? item?.facultyId ?? '',
        rank: Number(item?.rank ?? item?.preferenceRank ?? item?.preference_rank ?? index + 1),
      };
    })
    .sort((left, right) => left.rank - right.rank);
}

export function simulateMentorAllocation(submissions, faculty) {
  const capacityUse = new Map(faculty.map(person => [person.professor_id, Number(person.current_load ?? 0)]));
  const byId = new Map(faculty.map(person => [person.professor_id, person]));

  const ordered = [...submissions].sort((left, right) => {
    const leftSequence = Number(left.submission_sequence ?? Number.MAX_SAFE_INTEGER);
    const rightSequence = Number(right.submission_sequence ?? Number.MAX_SAFE_INTEGER);
    return leftSequence - rightSequence ||
      new Date(left.submitted_at).getTime() - new Date(right.submitted_at).getTime() ||
      Number(left.submission_id ?? left.id) - Number(right.submission_id ?? right.id);
  });

  return ordered.map((submission, index) => {
    const preferences = normalizePreferences(submission.faculty_preferences);
    const choice = preferences.find(preference => {
      const person = byId.get(preference.professorId);
      if (!person || !person.is_available) return false;
      const configuredCapacity = person.max_teams == null
        ? MAX_TEAMS_PER_PROFESSOR
        : Number(person.max_teams);
      const capacity = Number.isFinite(configuredCapacity)
        ? Math.min(MAX_TEAMS_PER_PROFESSOR, configuredCapacity)
        : MAX_TEAMS_PER_PROFESSOR;
      return (capacityUse.get(person.professor_id) ?? 0) < capacity;
    });

    if (!choice) {
      return {
        ...submission,
        fifoOrder: index + 1,
        status: 'WAITLISTED',
        assignedProfessorId: null,
        assignedProfessorName: null,
        preferenceRank: null,
      };
    }

    const mentor = byId.get(choice.professorId);
    capacityUse.set(mentor.professor_id, (capacityUse.get(mentor.professor_id) ?? 0) + 1);
    return {
      ...submission,
      fifoOrder: index + 1,
      status: 'ALLOCATED',
      assignedProfessorId: mentor.professor_id,
      assignedProfessorName: mentor.professor_name,
      preferenceRank: choice.rank,
    };
  });
}

function effectiveCapacity(person) {
  const configured = person.max_teams == null ? MAX_TEAMS_PER_PROFESSOR : Number(person.max_teams);
  return Number.isFinite(configured) ? Math.min(MAX_TEAMS_PER_PROFESSOR, configured) : MAX_TEAMS_PER_PROFESSOR;
}

/**
 * Pure helper. Derives a human-readable reason for each result of
 * simulateMentorAllocation by replaying the same checks in the same order.
 * It never changes the results; it returns a new array with an added `reason`.
 * `faculty` must be the same list (with the same current_load) given to the simulation.
 */
export function explainOutcome(results, faculty) {
  const byId = new Map(faculty.map(person => [person.professor_id, person]));
  const load = new Map(faculty.map(person => [person.professor_id, Number(person.current_load ?? 0)]));
  return results.map(result => {
    if (result.status === 'ALLOCATED') {
      const mentor = byId.get(result.assignedProfessorId);
      if (mentor) load.set(mentor.professor_id, (load.get(mentor.professor_id) ?? 0) + 1);
      return { ...result, reason: `Assigned to preference #${result.preferenceRank}.` };
    }
    const preferences = normalizePreferences(result.faculty_preferences);
    if (!preferences.length) return { ...result, reason: 'No faculty preferences were recorded for this team.' };
    const parts = preferences.map(preference => {
      const person = byId.get(preference.professorId);
      const label = `#${preference.rank} ${person?.professor_name ?? preference.professorId}`;
      if (!person) return `${label}: no mentor profile for this school`;
      if (!person.is_available) return `${label}: marked unavailable`;
      const capacity = effectiveCapacity(person);
      if ((load.get(person.professor_id) ?? 0) >= capacity)
        return `${label}: at capacity (${load.get(person.professor_id) ?? 0} of ${capacity}, limit ${MAX_TEAMS_PER_PROFESSOR})`;
      return `${label}: not selectable`;
    });
    return { ...result, reason: `Waitlisted. ${parts.join('; ')}.` };
  });
}

export function validPreferences(preferences, { legacy = false } = {}) {
  const max = legacy ? LEGACY_MAX_PREFERENCES : MAX_PREFERENCES;
  const min = legacy ? 1 : MAX_PREFERENCES;
  if (!Array.isArray(preferences) || preferences.length < min || preferences.length > max)
    return { error: legacy
      ? `Select between 1 and ${max} faculty preferences.`
      : `Select exactly ${max} different faculty in your order of preference.` };
  const seenIds = new Set();
  const seenRanks = new Set();
  const normalized = [];
  for (const [index, item] of preferences.entries()) {
    const professorId = typeof item === 'string'
      ? item.trim()
      : String(item?.professorId ?? item?.professor_id ?? '').trim();
    const rank = typeof item === 'string' ? index + 1 : Number(item?.rank ?? index + 1);
    if (!professorId || professorId.length > 10 || !Number.isInteger(rank) || rank < 1 || rank > max)
      return { error: `Each preference must have a valid faculty ID and rank from 1 to ${max}.` };
    if (seenIds.has(professorId)) return { error: 'A faculty member cannot appear more than once in preferences.' };
    if (seenRanks.has(rank)) return { error: 'Preference ranks must be unique.' };
    seenIds.add(professorId);
    seenRanks.add(rank);
    normalized.push({ professorId, rank });
  }
  if (seenRanks.size !== normalized.length || [...seenRanks].some((rank, index) => rank !== index + 1))
    return { error: 'Preference ranks must start at 1 and be sequential.' };
  return { preferences: normalized.sort((left, right) => left.rank - right.rank) };
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

const STUDENT_RUN_CSV_PATH = '/student/project-mentor/run/';

export function buildRunCsv(records) {
  return reportRows(records).map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function xmlCell(value) {
  const text = String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  return `<Cell><Data ss:Type="String">${text}</Data></Cell>`;
}

function reportRows(records) {
  return [
    ['Group ID', 'Project Title', 'Project Domain', 'Mentor Assigned', 'Faculty ID', 'Team Members'],
    ...records.map(record => [
      record.group_id,
      record.project_title,
      record.domain,
      record.assigned_professor_name,
      record.assigned_professor_id,
      (record.team_members ?? []).map(member => `${member.name} (${member.entryNumber})`).join('; '),
    ]),
  ];
}

async function loadFaculty(db, school) {
  const { rows } = await db.query(
    `SELECT mentor.professor_id, mentor.professor_name, mentor.domains,
            COALESCE(setting.max_teams, 4) AS max_teams,
            COALESCE(setting.is_available, TRUE) AS is_available,
            COALESCE(workload.current_load, 0)::int AS current_load
       FROM public.mentor_table mentor
       LEFT JOIN public.project_mentor_faculty_settings setting
         ON setting.school_name = mentor.school_name
        AND setting.professor_id = mentor.professor_id
       LEFT JOIN (
         SELECT professor_id, COUNT(*)::int AS current_load
           FROM public.project_mentor_assignments
          WHERE school = $1 AND status = 'ALLOCATED'
          GROUP BY professor_id
       ) workload ON workload.professor_id = mentor.professor_id
      WHERE mentor.school_name = $1
      ORDER BY mentor.professor_name, mentor.professor_id`,
    [school],
  );
  return rows.map(person => ({
    ...person,
    max_teams: person.max_teams == null
      ? MAX_TEAMS_PER_PROFESSOR
      : Number.isFinite(Number(person.max_teams))
        ? Math.min(MAX_TEAMS_PER_PROFESSOR, Number(person.max_teams))
      : MAX_TEAMS_PER_PROFESSOR,
    is_available: Boolean(person.is_available),
    current_load: Number(person.current_load),
    domains: extractDomains(person.domains),
  }));
}

async function loadSubmissions(db, school, sessionYear) {
  const orphanResult = await db.query(
    `SELECT COUNT(*)::int AS count
       FROM public.project_submission_form1 submission
      JOIN public.student_login student ON upper(student.entry_number) = upper(submission.entry_number)
      WHERE submission.session_year::text = $1::text
        AND student.school = $2
        AND submission.team_id IS NULL`,
    [sessionYear, school],
  );
  if (orphanResult.rows[0].count > 0) {
    throw Object.assign(
      new Error('Some Form-I submissions are not linked to registered teams. Review or migrate those submissions before allocation.'),
      { statusCode: 409 },
    );
  }

  const { rows } = await db.query(
    `SELECT submission.id AS submission_id, submission.team_id,
            team.group_id, submission.project_title,
            COALESCE(submission.domain, submission.project_area) AS domain,
            submission.faculty_preferences,
            submission.submission_sequence, submission.submitted_at,
            submission.submission_status,
            COALESCE(
              jsonb_agg(
                jsonb_build_object('entryNumber', member.entry_number, 'name', member.student_name)
                ORDER BY member.member_order
              ) FILTER (WHERE member.id IS NOT NULL),
              '[]'::jsonb
            ) AS team_members
       FROM public.project_submission_form1 submission
       JOIN public.project_mentor_teams team ON team.id = submission.team_id
       LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
      WHERE submission.session_year::text = $1::text
        AND team.school = $2
        AND submission.submission_status IN ('SUBMITTED', 'ALLOCATED', 'WAITLISTED')
      GROUP BY submission.id, team.id
      ORDER BY submission.submission_sequence NULLS LAST, submission.submitted_at, submission.id
      `,
    [sessionYear, school],
  );
  return rows;
}

async function readRun(db, school, sessionYear) {
  const { rows } = await db.query(
    `SELECT id, status, executed_by, executed_at, published_by, published_at
       FROM public.project_mentor_allocation_runs
      WHERE school = $1 AND academic_session = $2`,
    [school, sessionYear],
  );
  return rows[0] ?? null;
}

async function authorizeProjectCoordinator(req, res, next, pool, { write = false } = {}) {
  const user = req.user;
  const roles = user?.roles ?? [];
  const isHod = roles.includes('HOD');
  const isCoordinator = roles.includes('PROJECT_COORDINATOR') &&
    (user.permissions ?? []).includes('ALLOCATE_PROJECT_MENTORS');
  if (write ? !isCoordinator : !(isHod || isCoordinator)) {
    return res.status(403).json({ error: write
      ? 'Requires Project Coordinator access to change mentor allocation.'
      : 'Requires HOD or Project Coordinator access.' });
  }

  const roleCode = isHod && !write ? 'HOD' : 'PROJECT_COORDINATOR';
  try {
    const { rows } = await pool.query(
      `SELECT 1 FROM public.professor_role_assignments
        WHERE professor_id = $1 AND school = $2
          AND role_code = $3 AND is_active = TRUE
          AND ($4::text IS NULL OR session_year IS NULL OR session_year::text = $4::text)
        LIMIT 1`,
      [user.professorId, user.school, roleCode, write ? req.sessionYear ?? null : null],
    );
    if (!rows.length) return res.status(403).json({ error: `No active ${roleCode} assignment for this school.` });
    next();
  } catch (error) {
    console.error(`[PROJECT_MENTOR_AUTH] ${roleCode} check failed:`, error.message);
    res.status(500).json({ error: 'Unable to verify project mentor permissions.' });
  }
}

function sessionMiddleware(req, res, next) {
  const session = Number(req.params.sessionYear);
  if (!isValidSession(session)) return res.status(400).json({ error: 'Academic session must be a four-digit year.' });
  req.sessionYear = session;
  next();
}

function asyncRoute(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (isSchemaMissing(error)) {
        console.error('[PROJECT_MENTOR] Schema migration pending:', error.message);
        if (!res.headersSent) {
          const message = isProjectPublicationMissing(error) ? PROJECT_PUBLICATION_PENDING_MESSAGE : PROJECT_MENTOR_PENDING_MESSAGE;
          res.status(503).json({ error: message, code: 'SCHEMA_MIGRATION_PENDING' });
        }
        return;
      }
      const status = error.statusCode ?? 500;
      if (status === 500) console.error('[PROJECT_MENTOR] Request failed:', error.message);
      if (!res.headersSent) res.status(status).json({ error: status === 500 ? 'Project mentor operation failed.' : error.message });
    }
  };
}

function parseForm2WindowId(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const PROJECT_PUBLICATION_PENDING_MESSAGE = 'Project forms are unavailable: schema migration pending (a pending database update must be applied by an administrator).';

const PROJECT_MENTOR_PENDING_MESSAGE = 'Project mentor features are unavailable: schema migration pending (a pending database update must be applied by an administrator).';

function isSchemaMissing(error) {
  return error?.code === '42P01' || error?.code === '42703';
}

function isProjectPublicationMissing(error) {
  return (error?.code === '42P01' || error?.code === '42703') && /project_form_publication/.test(String(error.message));
}

async function loadForm2TeamContext(client, req, windowId, { lock = false } = {}) {
  const lockClause = lock ? 'FOR UPDATE OF team, member, submission_window' : '';
  const { rows } = await client.query(
    `SELECT team.id, team.group_id, team.school, team.academic_session, team.created_by,
            submission_window.submission_id AS window_id,
            (CURRENT_DATE BETWEEN submission_window.start_date AND submission_window.end_date) AS window_is_open
       FROM public.project_mentor_teams team
       JOIN public.project_mentor_team_members member ON member.team_id = team.id
       JOIN public.submission submission_window
         ON submission_window.submission_id = $1
        AND submission_window.year = team.academic_session
       JOIN public.professor_login coordinator
         ON coordinator.professor_id = submission_window.professor_id
        AND coordinator.school = team.school
       JOIN public.project_form_publication publication
         ON publication.submission_id = submission_window.submission_id
      WHERE upper(member.entry_number) = upper($2)
        AND team.school = $3
        AND LOWER(submission_window.type) = 'project'
        AND submission_window.form_type = 'FORM2'
      LIMIT 1 ${lockClause}`,
    [windowId, req.user.entryNumber, req.user.school],
  );
  if (!rows.length) return null;

  const team = rows[0];
  const { rows: teamMembers } = await client.query(
    `SELECT entry_number, student_name
       FROM public.project_mentor_team_members
      WHERE team_id = $1
      ORDER BY (entry_number = $2) DESC, member_order${lock ? ' FOR SHARE' : ''}`,
    [team.id, team.created_by],
  );
  const entryNumbers = teamMembers.map(member => member.entry_number);
  const normalizedEntries = entryNumbers.map(normalizeEntry);
  if (teamMembers.length < 1 || teamMembers.length > 3 ||
      entryNumbers.some(entry => typeof entry !== 'string' || !entry.trim()) ||
      new Set(normalizedEntries).size !== entryNumbers.length ||
      !normalizedEntries.includes(normalizeEntry(req.user.entryNumber)) ||
      teamMembers.some(member => typeof member.student_name !== 'string' || !member.student_name.trim())) {
    throw Object.assign(new Error('The current team membership is incomplete or invalid.'), { statusCode: 409 });
  }

  const { rows: studentRows } = await client.query(
    `SELECT entry_number, school
       FROM public.student_login
      WHERE upper(entry_number) = ANY($1::varchar[])${lock ? ' FOR SHARE' : ''}`,
    [normalizedEntries],
  );
  if (studentRows.length !== teamMembers.length ||
      new Set(studentRows.map(student => normalizeEntry(student.entry_number))).size !== teamMembers.length ||
      normalizedEntries.some(entry => !studentRows.some(student => normalizeEntry(student.entry_number) === entry)) ||
      studentRows.some(student => student.school !== team.school)) {
    throw Object.assign(new Error('Every current team member must have a valid student record in the team school.'), { statusCode: 409 });
  }
  const members = teamMembers.map(member => ({
    entry_number: member.entry_number,
    student_name: member.student_name,
  }));

  const { rows: allocations } = await client.query(
    `SELECT assignment.professor_id, professor.name_of_professor AS mentor_name,
            run.id AS allocation_run_id
       FROM public.project_mentor_assignments assignment
       JOIN public.project_mentor_allocation_runs run
         ON run.id = assignment.run_id
        AND run.school = assignment.school
        AND run.academic_session = assignment.academic_session
       JOIN public.professor_login professor
         ON professor.professor_id = assignment.professor_id
      WHERE assignment.team_id = $1
        AND assignment.school = $2
        AND assignment.academic_session = $3
        AND assignment.status = 'ALLOCATED'
        AND run.status = 'PUBLISHED'
      LIMIT 1
      FOR SHARE OF assignment, run`,
    [team.id, team.school, team.academic_session],
  );

  return { team, members, allocation: allocations[0] ?? null };
}

const form2SubmissionColumns = `window_id, entry_number, name, project_title, description,
  description_in_details, project_area, member1_name, member1_entry, member2_name, member2_entry,
  member3_name, member3_entry, session_year, team_name, num_members, team_id, group_id,
  academic_session, domain, subdomain, mentor_name, mentor_faculty, school, year, entry_numbers, submitted_at`;

function form2MemberSnapshot(members) {
  return members.map(member => ({ entryNumber: member.entry_number, name: member.student_name }));
}

function form2LegacyMemberValues(members) {
  return [
    members[1]?.student_name ?? null,
    members[1]?.entry_number ?? null,
    members[2]?.student_name ?? null,
    members[2]?.entry_number ?? null,
  ];
}

async function writeForm2Submission(req, res, method, pool) {
  const suppliedWindowId = method === 'GET' ? req.query.windowId : req.body?.windowId;
  const windowId = parseForm2WindowId(suppliedWindowId);
  if (windowId === null) return res.status(400).json({ error: 'A valid Form-II submission window is required.' });

  const projectTitle = typeof req.body?.projectTitle === 'string' ? req.body.projectTitle.trim() : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
  const descriptionInDetails = typeof req.body?.descriptionInDetails === 'string'
    ? req.body.descriptionInDetails.trim()
    : '';
  const projectArea = typeof req.body?.projectArea === 'string' ? req.body.projectArea.trim() : '';
  const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
  const subdomain = typeof req.body?.subdomain === 'string' ? req.body.subdomain.trim() : '';
  if (method !== 'GET' && (!projectTitle || projectTitle.length > 255 || !description ||
      description.length > 20000 || descriptionInDetails.length > 50000 ||
      projectArea.length > 255 || domain.length > 255 || subdomain.length > 255)) {
    return res.status(400).json({ error: 'Enter a project title and description within the allowed field lengths.' });
  }

  const client = await pool.connect();
  let beginAttempted = false;
  let transactionStarted = false;
  let commitAttempted = false;
  let rollbackAttempted = false;
  let discardClient = false;
  let releaseError;
  const rollbackTransaction = async () => {
    rollbackAttempted = true;
    try {
      await client.query('ROLLBACK');
      transactionStarted = false;
    } catch (error) {
      discardClient = true;
      transactionStarted = false;
      throw error;
    }
  };
  try {
    beginAttempted = true;
    await client.query('BEGIN');
    transactionStarted = true;
    const context = await loadForm2TeamContext(client, req, windowId, { lock: method !== 'GET' });
    if (!context) {
      await rollbackTransaction();
      return res.status(404).json({ error: 'No current team membership matches this Form-II window.' });
    }
    const { team, members, allocation } = context;
    const form1Result = await client.query(
      `SELECT form1.id
         FROM public.project_submission_form1 form1
         JOIN public.project_mentor_teams form1_team ON form1_team.id = form1.team_id
        WHERE form1.team_id = $1
          AND form1_team.school = $2
          AND form1_team.academic_session = $3
          AND form1.session_year::text = form1_team.academic_session::text
          AND form1.submission_status IN ('SUBMITTED', 'ALLOCATED', 'WAITLISTED')
        LIMIT 1${method === 'GET' ? '' : ' FOR SHARE OF form1'}`,
      [team.id, team.school, team.academic_session],
    );
    const hasForm1 = form1Result.rows.length > 0;
    const existing = await client.query(
      `SELECT ${form2SubmissionColumns}
         FROM public.project_submission_form2
        WHERE team_id = $1 AND academic_session = $2
        ORDER BY submitted_at DESC NULLS LAST
        LIMIT 1${method === 'GET' ? '' : ' FOR UPDATE'}`,
      [team.id, team.academic_session],
    );
    const submission = existing.rows[0] ?? null;

    if (method === 'GET') {
      await client.query('COMMIT');
      transactionStarted = false;
      const canSubmit = Boolean(hasForm1 && allocation && team.window_is_open);
      return res.json({ data: {
        canSubmit,
        blockedReason: !hasForm1
          ? 'Form-II is available only after a valid Form-I submission exists for this team and session.'
          : !allocation
          ? 'Form-II is available only after a mentor allocation is published for this team.'
          : !team.window_is_open ? 'The Form-II submission window is not currently open.' : null,
        team: { groupId: team.group_id, academicSession: team.academic_session },
        mentor: allocation ? { professorId: allocation.professor_id, name: allocation.mentor_name } : null,
        submission,
      } });
    }

    if (!team.window_is_open) {
      await rollbackTransaction();
      return res.status(403).json({ error: 'The matching Project Form-II window is not currently open.' });
    }
    if (!hasForm1) {
      await rollbackTransaction();
      return res.status(409).json({ error: 'A valid Form-I submission is required before Form-II submission or correction.' });
    }
    if (!allocation) {
      await rollbackTransaction();
      return res.status(403).json({ error: 'A published mentor allocation is required before Form-II submission or correction.' });
    }
    if (method === 'POST' && submission) {
      await rollbackTransaction();
      return res.status(409).json({ error: 'A Form-II submission already exists. Correct the existing submission instead.' });
    }
    if (method === 'PUT' && !submission) {
      await rollbackTransaction();
      return res.status(404).json({ error: 'There is no existing Form-II submission to correct.' });
    }

    let result;
    if (method === 'POST') {
      const snapshot = form2MemberSnapshot(members);
      const [member1Name, member1Entry, member2Name, member2Entry] = form2LegacyMemberValues(members);
      result = await client.query(
        `INSERT INTO public.project_submission_form2
           (window_id, entry_number, name, project_title, description, description_in_details,
            project_area, member1_name, member1_entry, member2_name, member2_entry,
            member3_name, member3_entry, session_year, team_name, num_members, team_id,
            group_id, academic_session, domain, subdomain, mentor_name, mentor_faculty,
            school, year, entry_numbers, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL, NULL,
                 $12::text, $13, $14, $15, $16, $17::integer, $18, $19, $20, $20,
                 $21, $17::integer, $22::jsonb, NOW())
         RETURNING ${form2SubmissionColumns}`,
        [windowId, members[0].entry_number, members[0].student_name, projectTitle, description,
          descriptionInDetails || null, projectArea || null, member1Name, member1Entry,
          member2Name, member2Entry, team.academic_session, team.group_id, members.length,
          team.id, team.group_id, team.academic_session, domain || null, subdomain || null,
          allocation.mentor_name, team.school, JSON.stringify(snapshot)],
      );
    } else {
      result = await client.query(
        `UPDATE public.project_submission_form2
            SET window_id = $1, project_title = $2, description = $3,
                description_in_details = $4, project_area = $5, domain = $6,
                subdomain = $7, mentor_name = $8, mentor_faculty = $8
          WHERE team_id = $9 AND academic_session = $10
          RETURNING ${form2SubmissionColumns}`,
        [windowId, projectTitle, description, descriptionInDetails || null, projectArea || null,
          domain || null, subdomain || null, allocation.mentor_name, team.id, team.academic_session],
      );
    }
    commitAttempted = true;
    await client.query('COMMIT');
    transactionStarted = false;
    return res.status(method === 'POST' ? 201 : 200).json({ data: result.rows[0] });
  } catch (error) {
    if (commitAttempted || (beginAttempted && !transactionStarted && !rollbackAttempted))
      discardClient = true;
    if (transactionStarted && !commitAttempted && !rollbackAttempted) {
      try {
        await rollbackTransaction();
      } catch (rollbackError) {
        console.error('[PROJECT_FORM2] Rollback failed:', rollbackError.message);
      }
    }
    if (error.code === '23505' && !discardClient) return res.status(409).json({ error: 'A Form-II submission already exists for this team and academic session.' });
    if (isProjectPublicationMissing(error)) return res.status(503).json({ error: PROJECT_PUBLICATION_PENDING_MESSAGE, code: 'SCHEMA_MIGRATION_PENDING' });
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    console.error('[PROJECT_FORM2] Submission failed:', error.message);
    return res.status(500).json({ error: 'Unable to process the Form-II submission.' });
  } finally {
    if (discardClient) releaseError = new Error('Form-II transaction outcome is uncertain.');
    client.release(releaseError);
  }
}

async function getEligibleFaculty(db, school, domain, professorIds) {
  const { rows } = await db.query(
    `SELECT professor_id, professor_name
       FROM public.mentor_table
      WHERE school_name = $1
        AND professor_id = ANY($2::varchar[])
        AND EXISTS (
          SELECT 1
            FROM regexp_split_to_table(COALESCE(domains, ''), ',') expertise(value)
           WHERE LOWER(BTRIM(expertise.value)) = LOWER($3)
        )`,
    [school, professorIds, domain],
  );
  return rows;
}

async function validateSubmissionPreferences(db, school, domain, rawPreferences) {
  const validation = validPreferences(rawPreferences, { legacy: true });
  if (validation.error) return validation;
  const faculty = await getEligibleFaculty(
    db,
    school,
    domain,
    validation.preferences.map(preference => preference.professorId),
  );
  if (faculty.length !== validation.preferences.length)
    return { error: 'Each preference must be a faculty member whose mentor_table domains include the selected domain.' };
  return validation;
}

function advisoryLock(client, school, sessionYear) {
  return acquireProjectForm1EligibilityLock(client, school, sessionYear);
}

function advisoryCapacityLock(client, school) {
  return client.query(
    'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
    [`project-mentor:${school}`, 'faculty-capacity'],
  );
}

function audit(db, req, sessionYear, action, details) {
  return db.query(
    `INSERT INTO public.project_mentor_audit_logs
       (actor_professor_id, school, academic_session, action, details)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [req.user.professorId, req.user.school, sessionYear, action, JSON.stringify(details)],
  );
}

function addRoutes(app, pool, requireAuth, requireStudent) {
  const readManager = (req, res, next) => authorizeProjectCoordinator(req, res, next, pool);
  const writeManager = (req, res, next) => authorizeProjectCoordinator(req, res, next, pool, { write: true });

  app.get('/student/project-mentor/domains', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT DISTINCT BTRIM(expertise.value) AS domain
         FROM public.mentor_table mentor
         CROSS JOIN LATERAL regexp_split_to_table(COALESCE(mentor.domains, ''), ',') expertise(value)
        WHERE mentor.school_name = $1 AND BTRIM(expertise.value) <> ''
        ORDER BY domain`,
      [req.user.school],
    );
    res.json({ data: rows.map(row => row.domain) });
  }));

  app.get('/student/project-mentor/eligible-faculty', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const domain = typeof req.query.domain === 'string' ? req.query.domain.trim() : '';
    if (!domain) return res.status(400).json({ error: 'A project domain is required.' });
    const { rows } = await pool.query(
      `SELECT professor_id, professor_name
         FROM public.mentor_table mentor
        WHERE mentor.school_name = $1
          AND EXISTS (
            SELECT 1
              FROM regexp_split_to_table(COALESCE(mentor.domains, ''), ',') expertise(value)
             WHERE LOWER(BTRIM(expertise.value)) = LOWER($2)
          )
        ORDER BY professor_name, professor_id`,
      [req.user.school, domain],
    );
    res.json({ data: rows });
  }));

  // ── Single-step Form-I routes (task 6.1) ─────────────────────────────────

  /**
   * GET /student/project-mentor/faculty
   * Returns all professors in the student's school from professor_login.
   * No domain filter (the full list is shown; student selects 10 ranked professors).
   */
  app.get('/student/project-mentor/faculty', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT professor_id AS id, name_of_professor AS name, designation AS department
         FROM public.professor_login
        WHERE school = $1
        ORDER BY name_of_professor, professor_id`,
      [req.user.school],
    );
    res.json({ data: rows });
  }));

  /**
   * GET /student/project-mentor/form1
   * Returns the saved Form-I for the signed-in student (most recent for the session).
   */
  app.get('/student/project-mentor/form1', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const sessionYear = req.query.sessionYear == null ? null : Number(req.query.sessionYear);
    if (sessionYear != null && !isValidSession(sessionYear))
      return res.status(400).json({ error: 'Academic session must be a four-digit year.' });
    const { rows } = await pool.query(
      `SELECT submission.id, submission.window_id, submission.entry_number, submission.name,
              submission.project_title, submission.description, submission.project_area,
              submission.member1_name, submission.member1_entry,
              submission.member2_name, submission.member2_entry,
              submission.submitted_at, submission.session_year, submission.team_name,
              submission.num_members, submission.team_id, submission.group_id,
              submission.domain, submission.faculty_preferences,
              submission.submission_sequence, submission.submission_status
         FROM public.project_submission_form1 submission
        WHERE upper(submission.entry_number) = upper($1)
          AND ($2::integer IS NULL OR submission.session_year::integer = $2)
        ORDER BY submission.submitted_at DESC NULLS LAST, submission.id DESC
        LIMIT 1`,
      [req.user.entryNumber, sessionYear],
    );
    if (!rows.length) return res.json({ data: null });
    res.json({ data: rows[0] });
  }));

  /**
   * POST /student/project-mentor/form1
   * Single-step Form-I: validate, create team internally, store submission in one transaction.
   * Request body (camelCase):
   *   windowId, entryNumber, name, projectTitle, description, projectArea, domain,
   *   teamName, member1Name, member1Entry, member2Name, member2Entry,
   *   facultyPreferences: [{ professorId, rank }] (exactly 10 distinct)
   */
  app.post('/student/project-mentor/form1', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const body = req.body ?? {};

    // --- Parse and validate fields ---
    const windowIdRaw = body.windowId;
    if (!/^\d+$/.test(String(windowIdRaw ?? '')))
      return res.status(400).json({ error: 'An active Project submission window is required.' });
    const windowId = Number(windowIdRaw);

    const entryNumber = normalizeEntry(req.user.entryNumber);
    const studentName = typeof body.name === 'string' ? body.name.trim() : '';
    const projectTitle = typeof body.projectTitle === 'string' ? body.projectTitle.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const projectArea = typeof body.projectArea === 'string' ? body.projectArea.trim() : '';
    const domain = typeof body.domain === 'string' ? body.domain.trim() : '';
    const teamName = typeof body.teamName === 'string' ? body.teamName.trim() : '';
    const member1Name = typeof body.member1Name === 'string' ? body.member1Name.trim() : '';
    const member1Entry = typeof body.member1Entry === 'string' ? normalizeEntry(body.member1Entry) : '';
    const member2Name = typeof body.member2Name === 'string' ? body.member2Name.trim() : '';
    const member2Entry = typeof body.member2Entry === 'string' ? normalizeEntry(body.member2Entry) : '';

    const fieldErrors = {};
    if (!projectTitle || projectTitle.length > 255) fieldErrors.projectTitle = 'Project title is required (max 255 characters).';
    if (!description) fieldErrors.description = 'Description is required.';
    if (!projectArea || projectArea.length > 255) fieldErrors.projectArea = 'Project area is required (max 255 characters).';
    if (!domain || domain.length > 255) fieldErrors.domain = 'Domain is required (max 255 characters).';
    if (!teamName || teamName.length > 255) fieldErrors.teamName = 'Team name is required (max 255 characters).';
    if (member1Name && !member1Entry) fieldErrors.member1Entry = 'Member 1 entry number is required when a name is given.';
    if (!member1Name && member1Entry) fieldErrors.member1Name = 'Member 1 name is required when an entry number is given.';
    if (member2Name && !member2Entry) fieldErrors.member2Entry = 'Member 2 entry number is required when a name is given.';
    if (!member2Name && member2Entry) fieldErrors.member2Name = 'Member 2 name is required when an entry number is given.';
    if (Object.keys(fieldErrors).length)
      return res.status(400).json({ error: 'Validation failed.', fields: fieldErrors });

    // --- Validate faculty preferences (exactly 10 distinct from professor_login) ---
    const prefValidation = validPreferences(body.facultyPreferences, { legacy: false });
    if (prefValidation.error) return res.status(400).json({ error: prefValidation.error });

    const client = await pool.connect();
    let beginAttempted = false;
    let transactionStarted = false;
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

      // Determine session year from window (and validate the window)
      const { rows: windows } = await client.query(
        `SELECT submission_id, year AS session_year
           FROM public.submission
          WHERE submission_id = $1
            AND LOWER(type) = 'project'
            AND form_type = 'FORM1'
            AND CURRENT_DATE BETWEEN start_date AND end_date
            AND EXISTS (
              SELECT 1 FROM public.project_form_publication pub
               WHERE pub.submission_id = public.submission.submission_id
            )`,
        [windowId],
      );
      if (!windows.length) {
        await rollbackTransaction();
        return res.status(403).json({ error: 'The Project submission window is closed, unpublished, or does not exist.' });
      }
      const sessionYear = Number(windows[0].session_year);

      await advisoryLock(client, req.user.school, sessionYear);

      // Check allocation lock
      if (await readRun(client, req.user.school, sessionYear)) {
        await rollbackTransaction();
        return res.status(409).json({ error: 'Project submissions are locked because mentor allocation has already executed.' });
      }

      // Validate faculty preferences exist in professor_login for this school
      const prefIds = prefValidation.preferences.map(p => p.professorId);
      const { rows: profRows } = await client.query(
        `SELECT professor_id FROM public.professor_login
          WHERE school = $1 AND professor_id = ANY($2::varchar[])`,
        [req.user.school, prefIds],
      );
      if (profRows.length !== prefIds.length) {
        await rollbackTransaction();
        const foundIds = new Set(profRows.map(r => r.professor_id));
        const missing = prefIds.filter(id => !foundIds.has(id));
        return res.status(400).json({ error: `Each preference must be a faculty member at this school. Unknown IDs: ${missing.join(', ')}.` });
      }

      // Validate member entries if provided
      const extraEntries = [member1Entry, member2Entry].filter(Boolean);
      const extraNames = new Map();
      if (extraEntries.length) {
        const { rows: memberStudents } = await client.query(
          `SELECT entry_number, name, school
             FROM public.student_login
            WHERE upper(entry_number) = ANY($1::varchar[])`,
          [extraEntries],
        );
        const foundByEntry = new Map(memberStudents.map(s => [normalizeEntry(s.entry_number), s]));
        const memberErrors = {};
        if (member1Entry) {
          const found = foundByEntry.get(member1Entry);
          if (!found) memberErrors.member1Entry = `Entry number ${member1Entry} was not found.`;
          else if (found.school !== req.user.school) memberErrors.member1Entry = `${member1Entry} is not a student in your school.`;
          else extraNames.set(member1Entry, found.name);
        }
        if (member2Entry) {
          const found = foundByEntry.get(member2Entry);
          if (!found) memberErrors.member2Entry = `Entry number ${member2Entry} was not found.`;
          else if (found.school !== req.user.school) memberErrors.member2Entry = `${member2Entry} is not a student in your school.`;
          else extraNames.set(member2Entry, found.name);
        }
        if (Object.keys(memberErrors).length) {
          await rollbackTransaction();
          return res.status(400).json({ error: 'Member validation failed.', fields: memberErrors });
        }
      }

      // Collect all entry numbers for team creation
      const memberEntries = [entryNumber, member1Entry, member2Entry].filter(Boolean);
      const memberEntriesUniq = [...new Set(memberEntries)];
      if (memberEntriesUniq.length !== memberEntries.length) {
        await rollbackTransaction();
        return res.status(400).json({ error: 'A student cannot appear more than once in the team.' });
      }

      // Build ordered list (by roll number for group_id)
      const parsed = memberEntriesUniq.map(parseEntryNumber);
      if (parsed.some(item => !item)) {
        await rollbackTransaction();
        return res.status(400).json({ error: 'Entry numbers must match formats such as 24BCS090.' });
      }
      const ordered = [...parsed].sort((a, b) => a.rollNumber - b.rollNumber);
      const groupId = `PRJ-${sessionYear}-${ordered.map(p => p.rollText).join('-')}-${ordered[0].degree.slice(0, 3)}`;

      // Check for existing allocation duplicate: team_id uniqueness enforced by uq_project_form1_team_submission
      // Check student already in a team for this session
      const { rows: existingMember } = await client.query(
        `SELECT member.team_id FROM public.project_mentor_team_members member
          JOIN public.project_mentor_teams team ON team.id = member.team_id
         WHERE upper(member.entry_number) = ANY($1::varchar[])
           AND team.school = $2
           AND team.academic_session = $3
         LIMIT 1`,
        [memberEntriesUniq, req.user.school, sessionYear],
      );
      if (existingMember.length) {
        await rollbackTransaction();
        return res.status(409).json({ error: 'One or more members are already registered in a team for this session.' });
      }

      // Build name map (leader from req.user, extras from student_login lookup)
      const nameByEntry = new Map();
      nameByEntry.set(entryNumber, studentName || req.user.name || '');
      if (member1Entry) nameByEntry.set(member1Entry, member1Name || extraNames.get(member1Entry) || '');
      if (member2Entry) nameByEntry.set(member2Entry, member2Name || extraNames.get(member2Entry) || '');

      // Create the team
      const { rows: teamRows } = await client.query(
        `INSERT INTO public.project_mentor_teams
           (group_id, school, academic_session, admission_year, degree, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, group_id, academic_session, status, created_at`,
        [groupId, req.user.school, sessionYear, ordered[0].admissionYear, ordered[0].degree, entryNumber],
      );
      const team = teamRows[0];

      for (const [index, student] of ordered.entries()) {
        await client.query(
          `INSERT INTO public.project_mentor_team_members
             (team_id, academic_session, entry_number, student_name, member_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [team.id, sessionYear, student.entryNumber, nameByEntry.get(student.entryNumber), index + 1],
        );
      }

      // Determine member1/member2 for Form-I columns (non-leader members in entry order)
      const nonLeaderOrdered = ordered.filter(p => p.entryNumber !== entryNumber);
      const form1Member1Entry = nonLeaderOrdered[0]?.entryNumber ?? null;
      const form1Member1Name = form1Member1Entry ? nameByEntry.get(form1Member1Entry) ?? null : null;
      const form1Member2Entry = nonLeaderOrdered[1]?.entryNumber ?? null;
      const form1Member2Name = form1Member2Entry ? nameByEntry.get(form1Member2Entry) ?? null : null;

      // Insert Form-I
      const { rows: submissionRows } = await client.query(
        `INSERT INTO public.project_submission_form1
           (window_id, entry_number, name, project_title, description, project_area,
            member1_name, member1_entry, member2_name, member2_entry,
            session_year, team_name, num_members, team_id, group_id, domain,
            faculty_preferences, submission_sequence, submission_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 $11, $12, $13, $14, $15, $6, $16::jsonb,
                 nextval('public.project_submission_form1_submission_sequence'), 'SUBMITTED')
         RETURNING id, submission_sequence, submitted_at, submission_status, session_year,
                   team_id, group_id, num_members`,
        [
          windowId, entryNumber, nameByEntry.get(entryNumber), projectTitle, description, domain,
          form1Member1Name, form1Member1Entry,
          form1Member2Name, form1Member2Entry,
          sessionYear, teamName, String(memberEntriesUniq.length),
          team.id, groupId,
          JSON.stringify(prefValidation.preferences),
        ],
      );

      await client.query(
        `UPDATE public.project_mentor_teams SET status = 'SUBMITTED', updated_at = NOW() WHERE id = $1`,
        [team.id],
      );

      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      res.status(201).json({ data: { ...submissionRows[0], groupId: team.group_id } });
    } catch (error) {
      if (beginAttempted && !transactionStarted) discardClient = true;
      if (commitAttempted) discardClient = true;
      if (transactionStarted && !commitAttempted && !discardClient) {
        try {
          await rollbackTransaction();
        } catch (rollbackError) {
          console.error('[PROJECT_FORM1_SINGLE] Rollback failed:', rollbackError.message);
        }
      }
      if (error.code === '23505' && !discardClient)
        return res.status(409).json({ error: 'This team or one of its members already has a project submission for the session.' });
      throw error;
    } finally {
      client.release(discardClient ? new Error('Project Form-I single-step transaction outcome is uncertain.') : undefined);
    }
  }));

  /**
   * PUT /student/project-mentor/form1/preferences
   * Saves the ranked faculty preference list for the student's current Form-I submission.
   * Accepts the same camelCase body used by the exploration test.
   */
  app.put('/student/project-mentor/form1/preferences', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const body = req.body ?? {};
    const prefValidation = validPreferences(body.facultyPreferences, { legacy: false });
    if (prefValidation.error) return res.status(400).json({ error: prefValidation.error });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Find the student's current SUBMITTED Form-I
      const { rows } = await client.query(
        `SELECT submission.id AS submission_id, submission.session_year, submission.team_id
           FROM public.project_submission_form1 submission
          WHERE upper(submission.entry_number) = upper($1)
            AND submission.submission_status = 'SUBMITTED'
          ORDER BY submission.submitted_at DESC NULLS LAST, submission.id DESC
          LIMIT 1
          FOR UPDATE OF submission`,
        [req.user.entryNumber],
      );
      if (!rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'No editable Form-I submission found.' });
      }
      const { submission_id, session_year, team_id } = rows[0];
      await advisoryLock(client, req.user.school, session_year);
      if (await readRun(client, req.user.school, session_year)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Faculty preferences are locked after mentor allocation executes.' });
      }

      // Validate professor IDs exist in professor_login for this school
      const prefIds = prefValidation.preferences.map(p => p.professorId);
      const { rows: profRows } = await client.query(
        `SELECT professor_id FROM public.professor_login
          WHERE school = $1 AND professor_id = ANY($2::varchar[])`,
        [req.user.school, prefIds],
      );
      if (profRows.length !== prefIds.length) {
        await client.query('ROLLBACK');
        const foundIds = new Set(profRows.map(r => r.professor_id));
        const missing = prefIds.filter(id => !foundIds.has(id));
        return res.status(400).json({ error: `Unknown professor IDs: ${missing.join(', ')}.` });
      }

      await client.query(
        `UPDATE public.project_submission_form1
            SET faculty_preferences = $1::jsonb
          WHERE id = $2`,
        [JSON.stringify(prefValidation.preferences), submission_id],
      );
      await client.query('COMMIT');
      void team_id;
      res.json({ success: true });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }));

  // ── End single-step Form-I routes ─────────────────────────────────────────

  app.get('/student/project-mentor/teams', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const sessionYear = req.query.sessionYear == null ? null : Number(req.query.sessionYear);
    if (sessionYear != null && !isValidSession(sessionYear))
      return res.status(400).json({ error: 'Academic session must be a four-digit year.' });
    const { rows } = await pool.query(
      `SELECT team.id, team.group_id, team.academic_session, team.status AS team_status,
              submission.id AS submission_id, submission.project_title,
              COALESCE(submission.domain, submission.project_area) AS domain,
              submission.submission_status, submission.faculty_preferences,
              CASE WHEN run.status = 'PUBLISHED' THEN assignment.status ELSE NULL END AS allocation_status,
              run.status AS allocation_run_status,
              CASE WHEN run.status = 'PUBLISHED' THEN mentor.professor_id ELSE NULL END AS mentor_id,
              CASE WHEN run.status = 'PUBLISHED' THEN mentor.professor_name ELSE NULL END AS mentor_name,
              COALESCE(
                jsonb_agg(
                  jsonb_build_object('entryNumber', member.entry_number, 'name', member.student_name)
                  ORDER BY member.member_order
                ) FILTER (WHERE member.id IS NOT NULL),
                '[]'::jsonb
              ) AS members
         FROM public.project_mentor_teams team
         JOIN public.project_mentor_team_members mine
           ON mine.team_id = team.id AND upper(mine.entry_number) = upper($1)
         LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
         LEFT JOIN public.project_submission_form1 submission ON submission.team_id = team.id
         LEFT JOIN public.project_mentor_allocation_runs run
           ON run.school = team.school AND run.academic_session = team.academic_session
         LEFT JOIN public.project_mentor_assignments assignment
           ON assignment.team_id = team.id AND assignment.run_id = run.id
         LEFT JOIN public.mentor_table mentor ON mentor.professor_id = assignment.professor_id
        WHERE team.school = $2 AND ($3::integer IS NULL OR team.academic_session = $3)
        GROUP BY team.id, submission.id, run.status, assignment.status, mentor.professor_id, mentor.professor_name
        ORDER BY team.created_at DESC`,
      [req.user.entryNumber, req.user.school, sessionYear],
    );
    res.json({ data: rows });
  }));

  app.post('/student/project-mentor/teams', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    const sessionYear = Number(req.body?.academicSession);
    const rawMembers = req.body?.members;
    if (!isValidSession(sessionYear)) return res.status(400).json({ error: 'Academic session must be a four-digit year.' });
    if (!Array.isArray(rawMembers) || rawMembers.length < 1 || rawMembers.length > 3)
      return res.status(400).json({ error: 'A project team must contain 1 to 3 students.' });

    const requestedEntries = rawMembers.map(entry => String(entry ?? '').trim().toUpperCase());
    if (new Set(requestedEntries).size !== requestedEntries.length)
      return res.status(400).json({ error: 'A student cannot be listed more than once in a team.' });
    if (!requestedEntries.includes(String(req.user.entryNumber).toUpperCase()))
      return res.status(400).json({ error: 'The signed-in student must be included in the team.' });
    const parsed = requestedEntries.map(parseEntryNumber);
    if (parsed.some(item => !item)) return res.status(400).json({ error: 'Entry numbers must match formats such as 24BCS090.' });
    if (parsed.some(item => item.admissionYear !== parsed[0].admissionYear))
      return res.status(400).json({ error: 'All team members must have the same admission year.' });
    if (parsed.some(item => item.degree !== parsed[0].degree))
      return res.status(400).json({ error: 'All team members must be enrolled in the same degree.' });

    const ordered = [...parsed].sort((left, right) => left.rollNumber - right.rollNumber);
    const client = await pool.connect();
    let beginAttempted = false;
    let transactionStarted = false;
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
      await advisoryLock(client, req.user.school, sessionYear);
      const { rows: students } = await client.query(
        `SELECT entry_number, name, school
           FROM public.student_login
          WHERE upper(entry_number) = ANY($1::varchar[])`,
        [requestedEntries],
      );
      const foundSchool = new Map(students.map(student => [normalizeEntry(student.entry_number), student.school]));
      const rejectedEntries = requestedEntries.filter(entry => foundSchool.get(entry) !== req.user.school);
      if (students.length !== requestedEntries.length || rejectedEntries.length > 0) {
        await rollbackTransaction();
        return res.status(400).json({ error: entryNotInSchoolMessage(rejectedEntries) });
      }

      const nameByEntry = new Map(students.map(student => [normalizeEntry(student.entry_number), student.name]));
      const groupId = `PRJ-${sessionYear}-${ordered.map(student => student.rollText).join('-')}`;
      const { rows: teamRows } = await client.query(
        `INSERT INTO public.project_mentor_teams
           (group_id, school, academic_session, admission_year, degree, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, group_id, academic_session, status, created_at`,
        [groupId, req.user.school, sessionYear, ordered[0].admissionYear, ordered[0].degree, req.user.entryNumber],
      );
      const team = teamRows[0];
      for (const [index, student] of ordered.entries()) {
        await client.query(
          `INSERT INTO public.project_mentor_team_members
             (team_id, academic_session, entry_number, student_name, member_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [team.id, sessionYear, student.entryNumber, nameByEntry.get(student.entryNumber), index + 1],
        );
      }
      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      res.status(201).json({ data: { ...team, members: ordered.map(student => ({ entryNumber: student.entryNumber, name: nameByEntry.get(student.entryNumber) })) } });
    } catch (error) {
      if (beginAttempted && !transactionStarted) discardClient = true;
      if (commitAttempted) discardClient = true;
      if (transactionStarted && !commitAttempted && !discardClient) {
        try {
          await rollbackTransaction();
        } catch (rollbackError) {
          console.error('[PROJECT_TEAM_CREATE] Rollback failed:', rollbackError.message);
        }
      }
      if (error.code === '23505' && !discardClient)
        return res.status(409).json({ error: 'A member is already registered in another team for this academic session, or this Group ID already exists.' });
      throw error;
    } finally {
      client.release(discardClient ? new Error('Project team transaction outcome is uncertain.') : undefined);
    }
  }));

  app.post('/student/project-mentor/teams/:teamId/submission', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    if (!/^\d+$/.test(req.params.teamId)) return res.status(400).json({ error: 'Invalid team ID.' });
    const { projectTitle, description, domain, facultyPreferences, windowId } = req.body ?? {};
    const title = typeof projectTitle === 'string' ? projectTitle.trim() : '';
    const details = typeof description === 'string' ? description.trim() : '';
    const selectedDomain = typeof domain === 'string' ? domain.trim() : '';
    if (!title || title.length > 255 || !details || !selectedDomain)
      return res.status(400).json({ error: 'Project title, description, and domain are required.' });
    if (!/^\d+$/.test(String(windowId ?? ''))) return res.status(400).json({ error: 'An active Project submission window is required.' });

    const client = await pool.connect();
    let beginAttempted = false;
    let transactionStarted = false;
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
      const { rows: teamLookup } = await client.query(
        `SELECT team.academic_session
           FROM public.project_mentor_teams team
           JOIN public.project_mentor_team_members member ON member.team_id = team.id
          WHERE team.id = $1 AND team.school = $2 AND upper(member.entry_number) = upper($3)`,
        [req.params.teamId, req.user.school, req.user.entryNumber],
      );
      if (!teamLookup.length) {
        await rollbackTransaction();
        return res.status(404).json({ error: 'Team not found or you are not a team member.' });
      }
      await advisoryLock(client, req.user.school, teamLookup[0].academic_session);
      const { rows: teamRows } = await client.query(
        `SELECT team.id, team.group_id, team.academic_session
           FROM public.project_mentor_teams team
           JOIN public.project_mentor_team_members member ON member.team_id = team.id
          WHERE team.id = $1 AND team.school = $2 AND upper(member.entry_number) = upper($3)
          FOR UPDATE OF team`,
        [req.params.teamId, req.user.school, req.user.entryNumber],
      );
      if (!teamRows.length) {
        await rollbackTransaction();
        return res.status(404).json({ error: 'Team not found or you are not a team member.' });
      }
      const team = teamRows[0];

      const run = await readRun(client, req.user.school, team.academic_session);
      if (run) {
        await rollbackTransaction();
        return res.status(409).json({ error: 'Project submissions and preferences are locked because mentor allocation has already executed.' });
      }
      const { rows: windows } = await client.query(
        `SELECT submission_id
           FROM public.submission
          WHERE submission_id = $1 AND year = $2
            AND LOWER(type) = 'project'
            AND form_type = 'FORM1'
            AND CURRENT_DATE BETWEEN start_date AND end_date
            AND EXISTS (
              SELECT 1 FROM public.project_form_publication publication
               WHERE publication.submission_id = public.submission.submission_id
            )`,
        [windowId, team.academic_session],
      );
      if (!windows.length) {
        await rollbackTransaction();
        return res.status(403).json({ error: 'The Project submission window is closed or does not match the team session.' });
      }

      const { rows: existing } = await client.query(
        `SELECT id FROM public.project_submission_form1 WHERE team_id = $1 FOR UPDATE`,
        [team.id],
      );
      if (existing.length) {
        await rollbackTransaction();
        return res.status(409).json({ error: 'This team has already submitted a project.' });
      }
      const domainRows = await client.query(
        `SELECT 1
           FROM public.mentor_table mentor
          WHERE mentor.school_name = $1
            AND EXISTS (
              SELECT 1 FROM regexp_split_to_table(COALESCE(mentor.domains, ''), ',') expertise(value)
               WHERE LOWER(BTRIM(expertise.value)) = LOWER($2)
            )
          LIMIT 1`,
        [req.user.school, selectedDomain],
      );
      if (!domainRows.rowCount) {
        await rollbackTransaction();
        return res.status(400).json({ error: 'Choose a domain from the faculty mentor domain catalogue.' });
      }
      const preferences = await validateSubmissionPreferences(client, req.user.school, selectedDomain, facultyPreferences);
      if (preferences.error) {
        await rollbackTransaction();
        return res.status(400).json({ error: preferences.error });
      }
      const { rows: members } = await client.query(
        `SELECT entry_number, student_name
           FROM public.project_mentor_team_members
          WHERE team_id = $1
          ORDER BY member_order`,
        [team.id],
      );
      const member2 = members[1] ?? null;
      const leader = members.find(member => normalizeEntry(member.entry_number) === normalizeEntry(req.user.entryNumber)) ?? members[0];
      const { rows: submissionRows } = await client.query(
        `INSERT INTO public.project_submission_form1
           (window_id, entry_number, name, project_title, description, project_area,
            member1_name, member1_entry, member2_name, member2_entry,
            session_year, team_name, num_members,
            team_id, group_id, domain, faculty_preferences,
            submission_sequence, submission_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 $11, $12, $13, $14, $15, $6, $16::jsonb,
                 nextval('public.project_submission_form1_submission_sequence'), 'SUBMITTED')
         RETURNING id, submission_sequence, submitted_at, submission_status`,
        [
          Number(windowId), leader.entry_number, leader.student_name, title, details, selectedDomain,
          leader.student_name, leader.entry_number,
          member2?.student_name ?? null, member2?.entry_number ?? null,
          team.academic_session, team.group_id, String(members.length),
          team.id, team.group_id, JSON.stringify(preferences.preferences),
        ],
      );
      await client.query(
        `UPDATE public.project_mentor_teams SET status = 'SUBMITTED', updated_at = NOW() WHERE id = $1`,
        [team.id],
      );
      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      res.status(201).json({ data: { ...submissionRows[0], groupId: team.group_id } });
    } catch (error) {
      if (beginAttempted && !transactionStarted) discardClient = true;
      if (commitAttempted) discardClient = true;
      if (transactionStarted && !commitAttempted && !discardClient) {
        try {
          await rollbackTransaction();
        } catch (rollbackError) {
          console.error('[PROJECT_FORM1_SUBMIT] Rollback failed:', rollbackError.message);
        }
      }
      if (error.code === '23505' && !discardClient)
        return res.status(409).json({ error: 'This team or one of its members already has a project submission for the session.' });
      throw error;
    } finally {
      client.release(discardClient ? new Error('Project Form-I transaction outcome is uncertain.') : undefined);
    }
  }));

  app.put('/student/project-mentor/teams/:teamId/preferences', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    if (!/^\d+$/.test(req.params.teamId)) return res.status(400).json({ error: 'Invalid team ID.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: teamLookup } = await client.query(
        `SELECT team.academic_session
           FROM public.project_mentor_teams team
           JOIN public.project_mentor_team_members member
             ON member.team_id = team.id AND upper(member.entry_number) = upper($3)
          WHERE team.id = $1 AND team.school = $2`,
        [req.params.teamId, req.user.school, req.user.entryNumber],
      );
      if (!teamLookup.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Editable project submission not found.' });
      }
      await advisoryLock(client, req.user.school, teamLookup[0].academic_session);
      const { rows } = await client.query(
        `SELECT team.academic_session, submission.id AS submission_id, submission.domain
           FROM public.project_mentor_teams team
           JOIN public.project_mentor_team_members member
             ON member.team_id = team.id AND upper(member.entry_number) = upper($3)
           JOIN public.project_submission_form1 submission ON submission.team_id = team.id
          WHERE team.id = $1 AND team.school = $2 AND submission.submission_status = 'SUBMITTED'
          FOR UPDATE OF team, submission`,
        [req.params.teamId, req.user.school, req.user.entryNumber],
      );
      if (!rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Editable project submission not found.' });
      }
      if (await readRun(client, req.user.school, rows[0].academic_session)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Faculty preferences are locked after mentor allocation executes.' });
      }
      const validation = await validateSubmissionPreferences(client, req.user.school, rows[0].domain, req.body?.facultyPreferences);
      if (validation.error) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: validation.error });
      }
      await client.query(
        `UPDATE public.project_submission_form1
            SET faculty_preferences = $1::jsonb
          WHERE id = $2`,
        [JSON.stringify(validation.preferences), rows[0].submission_id],
      );
      await client.query('COMMIT');
      res.json({ success: true });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }));

  app.get('/project-mentor/:sessionYear/teams',
    requireAuth, sessionMiddleware, readManager,
    asyncRoute(async (req, res) => {
      const submissions = await loadSubmissions(pool, req.user.school, req.sessionYear);
      const run = await readRun(pool, req.user.school, req.sessionYear);
      const assignments = new Map();
      if (run) {
        const { rows } = await pool.query(
          `SELECT assignment.team_id, assignment.status,
                  assignment.professor_id, assignment.preference_rank,
                  mentor.professor_name
             FROM public.project_mentor_assignments assignment
             LEFT JOIN public.mentor_table mentor
               ON mentor.professor_id = assignment.professor_id
            WHERE assignment.run_id = $1`,
          [run.id],
        );
        for (const assignment of rows) assignments.set(String(assignment.team_id), assignment);
      }
      const faculty = await loadFaculty(pool, req.user.school);
      // Replay in FIFO order. After a run, the stored outcome is used and the load
      // contributed by that run is removed so capacity reasons match the time of allocation.
      let replayFaculty = faculty;
      let replay;
      if (run) {
        const runLoad = new Map();
        for (const assignment of assignments.values()) {
          if (assignment.status === 'ALLOCATED' && assignment.professor_id)
            runLoad.set(assignment.professor_id, (runLoad.get(assignment.professor_id) ?? 0) + 1);
        }
        replayFaculty = faculty.map(person => ({
          ...person,
          current_load: Math.max(0, person.current_load - (runLoad.get(person.professor_id) ?? 0)),
        }));
        replay = submissions.map((submission, index) => {
          const assignment = assignments.get(String(submission.team_id));
          return {
            ...submission,
            fifoOrder: index + 1,
            status: assignment?.status ?? 'WAITLISTED',
            assignedProfessorId: assignment?.professor_id ?? null,
            preferenceRank: assignment?.preference_rank ?? null,
          };
        });
      } else {
        replay = simulateMentorAllocation(submissions, faculty);
      }
      const reasons = new Map(
        explainOutcome(replay, replayFaculty).map(item => [String(item.team_id), item.reason]),
      );
      res.json({
        data: submissions.map(submission => ({
          ...submission,
          assignment: assignments.get(String(submission.team_id)) ?? null,
          reason: reasons.get(String(submission.team_id)) ?? null,
        })),
        run,
      });
    }),
  );

  app.get('/project-mentor/:sessionYear/faculty',
    requireAuth, sessionMiddleware, readManager,
    asyncRoute(async (req, res) => {
      res.json({ data: await loadFaculty(pool, req.user.school) });
    }),
  );

  app.put('/project-mentor/:sessionYear/faculty-settings',
    requireAuth, sessionMiddleware, writeManager,
    asyncRoute(async (req, res) => {
      const requestedSettings = req.body?.settings;
      if (!Array.isArray(requestedSettings) || requestedSettings.length === 0)
        return res.status(400).json({ error: 'At least one faculty setting is required.' });

      const settings = [];
      const professorIds = new Set();
      for (const item of requestedSettings) {
        const professorId = item?.professorId;
        const maxTeams = item?.maxTeams;
        const isAvailable = item?.isAvailable;
        if (typeof professorId !== 'string' || !/^[A-Za-z0-9]{1,10}$/.test(professorId) ||
            !Number.isInteger(maxTeams) || maxTeams < 0 || maxTeams > MAX_TEAMS_PER_PROFESSOR)
          return res.status(400).json({ error: 'Faculty ID or maximum team capacity is invalid.' });
        if (typeof isAvailable !== 'boolean')
          return res.status(400).json({ error: 'isAvailable must be a boolean.' });
        if (professorIds.has(professorId))
          return res.status(400).json({ error: 'A faculty member can only appear once in a settings update.' });
        professorIds.add(professorId);
        settings.push({ professorId, maxTeams, isAvailable });
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await advisoryLock(client, req.user.school, req.sessionYear);
        await advisoryCapacityLock(client, req.user.school);
        if (await readRun(client, req.user.school, req.sessionYear)) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Faculty capacity is locked after allocation executes for this session.' });
        }

        const ids = settings.map(setting => setting.professorId);
        const { rows: mentors } = await client.query(
          `SELECT professor_id
             FROM public.mentor_table
            WHERE school_name = $1 AND professor_id = ANY($2::varchar[])`,
          [req.user.school, ids],
        );
        if (mentors.length !== settings.length) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'One or more faculty members are not in this school mentor catalogue.' });
        }

        const { rows: workloadRows } = await client.query(
          `SELECT professor_id, COUNT(*)::int AS current_load
             FROM public.project_mentor_assignments
            WHERE school = $1 AND professor_id = ANY($2::varchar[]) AND status = 'ALLOCATED'
            GROUP BY professor_id`,
          [req.user.school, ids],
        );
        const workloadByFaculty = new Map(workloadRows.map(row => [row.professor_id, row.current_load]));
        if (settings.some(setting => setting.maxTeams < (workloadByFaculty.get(setting.professorId) ?? 0))) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Maximum teams cannot be lower than a faculty member’s current assigned workload.' });
        }

        for (const setting of settings) {
          await client.query(
            `INSERT INTO public.project_mentor_faculty_settings
               (school_name, professor_id, max_teams, is_available, updated_by, updated_at)
             VALUES ($1, $2, $3, $4, $5, NOW())
             ON CONFLICT (school_name, professor_id)
             DO UPDATE SET max_teams = EXCLUDED.max_teams,
                           is_available = EXCLUDED.is_available,
                           updated_by = EXCLUDED.updated_by,
                           updated_at = NOW()`,
            [req.user.school, setting.professorId, setting.maxTeams, setting.isAvailable, req.user.professorId],
          );
          await audit(client, req, req.sessionYear, 'UPDATE_FACULTY_SETTINGS', setting);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      res.json({ success: true, updated: settings.length });
    }),
  );

  app.put('/project-mentor/:sessionYear/faculty/:professorId',
    requireAuth, sessionMiddleware, writeManager,
    asyncRoute(async (req, res) => {
      const { professorId } = req.params;
      const maxTeams = Number(req.body?.maxTeams);
      const isAvailable = req.body?.isAvailable;
      if (!/^[A-Za-z0-9]{1,10}$/.test(professorId) || !Number.isInteger(maxTeams) || maxTeams < 0 || maxTeams > MAX_TEAMS_PER_PROFESSOR)
        return res.status(400).json({ error: 'Faculty ID or maximum team capacity is invalid.' });
      if (typeof isAvailable !== 'boolean') return res.status(400).json({ error: 'isAvailable must be a boolean.' });
      const mentor = await pool.query(
        `SELECT 1 FROM public.mentor_table WHERE school_name = $1 AND professor_id = $2`,
        [req.user.school, professorId],
      );
      if (!mentor.rowCount) return res.status(404).json({ error: 'Faculty member is not in this school mentor catalogue.' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await advisoryLock(client, req.user.school, req.sessionYear);
        await advisoryCapacityLock(client, req.user.school);
        if (await readRun(client, req.user.school, req.sessionYear)) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Faculty capacity is locked after allocation executes for this session.' });
        }
        const { rows: workloadRows } = await client.query(
          `SELECT COUNT(*)::int AS current_load
             FROM public.project_mentor_assignments
            WHERE school = $1 AND professor_id = $2 AND status = 'ALLOCATED'`,
          [req.user.school, professorId],
        );
        if (maxTeams < workloadRows[0].current_load) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Maximum teams cannot be lower than the faculty member’s current assigned workload.' });
        }
        await client.query(
        `INSERT INTO public.project_mentor_faculty_settings
           (school_name, professor_id, max_teams, is_available, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (school_name, professor_id)
         DO UPDATE SET max_teams = EXCLUDED.max_teams,
                       is_available = EXCLUDED.is_available,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = NOW()`,
          [req.user.school, professorId, maxTeams, isAvailable, req.user.professorId],
        );
        await audit(client, req, req.sessionYear, 'UPDATE_FACULTY_SETTINGS', { professorId, maxTeams, isAvailable });
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      res.json({ success: true });
    }),
  );

  app.post('/project-mentor/:sessionYear/preview',
    requireAuth, sessionMiddleware, readManager,
    asyncRoute(async (req, res) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const submissions = await loadSubmissions(client, req.user.school, req.sessionYear);
        const faculty = await loadFaculty(client, req.user.school);
        const run = await readRun(client, req.user.school, req.sessionYear);
        if (run) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Preview is unavailable after allocation execution. Review the saved results instead.' });
        }
        const preview = explainOutcome(simulateMentorAllocation(submissions, faculty), faculty);
        await client.query('COMMIT');
        res.json({ data: preview, run, readOnly: true });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }),
  );

  app.post('/project-mentor/:sessionYear/execute',
    requireAuth, sessionMiddleware, writeManager,
    asyncRoute(async (req, res) => {
      const client = await pool.connect();
      let beginAttempted = false;
      let transactionStarted = false;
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
        await advisoryLock(client, req.user.school, req.sessionYear);
        await advisoryCapacityLock(client, req.user.school);
        const existingRun = await readRun(client, req.user.school, req.sessionYear);
        if (existingRun) {
          await rollbackTransaction();
          return res.status(409).json({ error: 'Mentor allocation has already executed for this academic session.' });
        }
        await client.query(
          `SELECT submission.id
             FROM public.project_submission_form1 submission
             JOIN public.project_mentor_teams team ON team.id = submission.team_id
            WHERE team.school = $1 AND team.academic_session = $2
            FOR UPDATE OF submission, team`,
          [req.user.school, req.sessionYear],
        );
        const submissions = await loadSubmissions(client, req.user.school, req.sessionYear);
        if (!submissions.length) {
          await rollbackTransaction();
          return res.status(409).json({ error: 'No eligible project submissions exist for this session.' });
        }
        const { rows: priorAssignments } = await client.query(
          `SELECT assignment.team_id
             FROM public.project_mentor_assignments assignment
             JOIN public.project_mentor_teams team ON team.id = assignment.team_id
            WHERE team.school = $1 AND team.academic_session = $2`,
          [req.user.school, req.sessionYear],
        );
        if (priorAssignments.length) {
          await rollbackTransaction();
          return res.status(409).json({ error: 'Existing mentor assignments were found. Resolve them before executing allocation.' });
        }
        const faculty = await loadFaculty(client, req.user.school);
        await client.query(
          `SELECT 1
             FROM public.project_mentor_faculty_settings
            WHERE school_name = $1
            FOR UPDATE`,
          [req.user.school],
        );
        const results = simulateMentorAllocation(submissions, faculty);
        const { rows: runRows } = await client.query(
          `INSERT INTO public.project_mentor_allocation_runs
             (school, academic_session, status, executed_by)
           VALUES ($1, $2, 'EXECUTED', $3)
           RETURNING id, status, executed_at, executed_by`,
          [req.user.school, req.sessionYear, req.user.professorId],
        );
        const run = runRows[0];
        for (const result of results) {
          await client.query(
            `INSERT INTO public.project_mentor_assignments
               (run_id, team_id, school, academic_session, professor_id, preference_rank, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [run.id, result.team_id, req.user.school, req.sessionYear,
              result.assignedProfessorId, result.preferenceRank, result.status],
          );
          await client.query(
            `UPDATE public.project_submission_form1
                SET submission_status = $1
              WHERE id = $2`,
            [result.status, result.submission_id],
          );
          await client.query(
            `UPDATE public.project_mentor_teams
                SET status = $1, updated_at = NOW()
              WHERE id = $2`,
            [result.status, result.team_id],
          );
        }
        await audit(client, req, req.sessionYear, 'EXECUTE_ALLOCATION', {
          runId: run.id,
          submissionCount: results.length,
          allocatedCount: results.filter(item => item.status === 'ALLOCATED').length,
          waitlistedCount: results.filter(item => item.status === 'WAITLISTED').length,
        });
        commitAttempted = true;
        await client.query('COMMIT');
        transactionStarted = false;
        res.status(201).json({
          run,
          data: explainOutcome(results, faculty),
          counts: {
            allocated: results.filter(item => item.status === 'ALLOCATED').length,
            waitlisted: results.filter(item => item.status === 'WAITLISTED').length,
          },
        });
      } catch (error) {
        if (beginAttempted && !transactionStarted) discardClient = true;
        if (commitAttempted) discardClient = true;
        if (transactionStarted && !commitAttempted && !discardClient) {
          try {
            await rollbackTransaction();
          } catch (rollbackError) {
            console.error('[PROJECT_MENTOR_ALLOCATION] Rollback failed:', rollbackError.message);
          }
        }
        if (error.code === '23505' && !discardClient)
          return res.status(409).json({ error: 'Allocation already exists for this session.' });
        throw error;
      } finally {
        client.release(discardClient ? new Error('Project mentor allocation transaction outcome is uncertain.') : undefined);
      }
    }),
  );

  app.post('/project-mentor/:sessionYear/publish',
    requireAuth, sessionMiddleware, writeManager,
    asyncRoute(async (req, res) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await advisoryLock(client, req.user.school, req.sessionYear);
        const { rows } = await client.query(
          `UPDATE public.project_mentor_allocation_runs
              SET status = 'PUBLISHED', published_by = $1, published_at = NOW()
            WHERE school = $2 AND academic_session = $3 AND status = 'EXECUTED'
            RETURNING id, status, published_at`,
          [req.user.professorId, req.user.school, req.sessionYear],
        );
        if (!rows.length) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'An executed, unpublished mentor allocation was not found.' });
        }
        const runId = rows[0].id;
        // One notification per student per team per run. The run id is in the event key
        // and the CSV link is in the message; the CSV itself is built on request.
        const { rowCount: notified } = await client.query(
          `INSERT INTO public.notifications
             (recipient_student_entry_number, notification_type, title, message,
              related_role, sender_professor_id, event_key)
           SELECT DISTINCT ON (student.entry_number)
                  student.entry_number, 'MENTOR_ALLOCATION_PUBLISHED',
                  'Project mentor allocation published',
                  'Project mentor allocation for session ' || $4::text || ' is published. Download the team-to-faculty list: '
                    || $5::text || assignment.run_id::text || '/csv',
                  'PROJECT_COORDINATOR', $1,
                  'MENTOR_PUBLISH:' || assignment.run_id::text || ':' || student.entry_number
             FROM public.project_mentor_assignments assignment
             JOIN public.project_mentor_team_members member ON member.team_id = assignment.team_id
             JOIN public.student_login student
               ON UPPER(student.entry_number) = UPPER(member.entry_number)
              AND student.school = $2
            WHERE assignment.run_id = $3
            ORDER BY student.entry_number
           ON CONFLICT (recipient_student_entry_number, event_key)
             WHERE recipient_student_entry_number IS NOT NULL
               AND event_key IS NOT NULL
             DO NOTHING`,
          [req.user.professorId, req.user.school, runId, String(req.sessionYear), STUDENT_RUN_CSV_PATH],
        );
        await audit(client, req, req.sessionYear, 'PUBLISH_ALLOCATION', { runId, notifiedStudents: notified });
        await client.query('COMMIT');
        res.json({ run: rows[0] });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }),
  );

  app.get('/student/project-mentor/run/:runId/csv', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    if (!/^\d{1,18}$/.test(req.params.runId)) return res.status(404).json({ error: 'Allocation run not found.' });
    const { rows: runs } = await pool.query(
      `SELECT run.id, run.school, run.academic_session
         FROM public.project_mentor_allocation_runs run
        WHERE run.id = $1 AND run.status = 'PUBLISHED'`,
      [req.params.runId],
    );
    if (!runs.length) return res.status(404).json({ error: 'Allocation run not found.' });
    const run = runs[0];
    const { rows: students } = await pool.query(
      `SELECT school, year FROM public.student_login WHERE UPPER(entry_number) = UPPER($1)`,
      [String(req.user.entryNumber).trim()],
    );
    const student = students[0];
    if (!student || student.school !== run.school || String(student.year) !== String(run.academic_session))
      return res.status(403).json({ error: 'This allocation is not available to your school and session.' });
    const { rows } = await pool.query(
      `SELECT team.group_id, submission.project_title,
              COALESCE(submission.domain, submission.project_area) AS domain,
              assignment.status, assignment.professor_id AS assigned_professor_id,
              mentor.professor_name AS assigned_professor_name,
              COALESCE(
                jsonb_agg(
                  jsonb_build_object('entryNumber', member.entry_number, 'name', member.student_name)
                  ORDER BY member.member_order
                ) FILTER (WHERE member.id IS NOT NULL),
                '[]'::jsonb
              ) AS team_members
         FROM public.project_mentor_assignments assignment
         JOIN public.project_mentor_teams team ON team.id = assignment.team_id
         JOIN public.project_submission_form1 submission ON submission.team_id = team.id
         LEFT JOIN public.mentor_table mentor ON mentor.professor_id = assignment.professor_id
         LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
        WHERE assignment.run_id = $1
        GROUP BY team.id, submission.id, assignment.id, mentor.professor_name
        ORDER BY submission.submission_sequence, submission.submitted_at, submission.id`,
      [run.id],
    );
    const records = rows.map(row => ({
      ...row,
      assigned_professor_id: row.status === 'ALLOCATED' ? row.assigned_professor_id : '',
      assigned_professor_name: row.status === 'ALLOCATED' ? row.assigned_professor_name : 'Waitlisted',
    }));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="project_mentor_allocations_${run.academic_session}.csv"`);
    res.type('text/csv; charset=utf-8').send(buildRunCsv(records));
  }));

  app.get('/project-mentor/:sessionYear/report.:format',
    requireAuth, sessionMiddleware, readManager,
    asyncRoute(async (req, res) => {
      if (!['csv', 'xls'].includes(req.params.format)) return res.status(404).json({ error: 'Report format is not supported.' });
      const run = await readRun(pool, req.user.school, req.sessionYear);
      if (!run) return res.status(404).json({ error: 'No mentor allocation report exists for this session.' });
      const { rows } = await pool.query(
        `SELECT team.group_id, submission.project_title,
                COALESCE(submission.domain, submission.project_area) AS domain,
                assignment.status, assignment.professor_id AS assigned_professor_id,
                mentor.professor_name AS assigned_professor_name,
                COALESCE(
                  jsonb_agg(
                    jsonb_build_object('entryNumber', member.entry_number, 'name', member.student_name)
                    ORDER BY member.member_order
                  ) FILTER (WHERE member.id IS NOT NULL),
                  '[]'::jsonb
                ) AS team_members
           FROM public.project_mentor_assignments assignment
           JOIN public.project_mentor_teams team ON team.id = assignment.team_id
           JOIN public.project_submission_form1 submission ON submission.team_id = team.id
           LEFT JOIN public.mentor_table mentor ON mentor.professor_id = assignment.professor_id
           LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
          WHERE assignment.run_id = $1
          GROUP BY team.id, submission.id, assignment.id, mentor.professor_name
          ORDER BY submission.submission_sequence, submission.submitted_at, submission.id`,
        [run.id],
      );
      const records = rows.map(row => ({
        ...row,
        assigned_professor_id: row.status === 'ALLOCATED' ? row.assigned_professor_id : '',
        assigned_professor_name: row.status === 'ALLOCATED' ? row.assigned_professor_name : 'Waitlisted',
      }));
      const filename = `project_mentor_allocations_${req.sessionYear}.${req.params.format}`;
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      if (req.params.format === 'csv') {
        const content = reportRows(records).map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
        res.type('text/csv; charset=utf-8').send(content);
      } else {
        const xml = `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Mentor Allocations"><Table>${reportRows(records).map(row => `<Row>${row.map(xmlCell).join('')}</Row>`).join('')}</Table></Worksheet></Workbook>`;
        res.type('application/vnd.ms-excel; charset=utf-8').send(xml);
      }
    }),
  );

  app.get('/faculty/project-mentor', requireAuth, asyncRoute(async (req, res) => {
    const professorId = typeof req.user?.professorId === 'string' ? req.user.professorId.trim() : '';
    const school = typeof req.user?.school === 'string' ? req.user.school.trim() : '';
    if (req.user?.role !== 'professor' || !professorId || !school)
      return res.status(403).json({ error: 'Only faculty can view their mentor profile.' });
    const [mentorResult, faculty, loginResult] = await Promise.all([
      pool.query(
        `SELECT professor_id, professor_name, domains
           FROM public.mentor_table
          WHERE professor_id = $1 AND school_name = $2`,
        [professorId, school],
      ),
      loadFaculty(pool, school),
      pool.query(
        `SELECT professor_id, name_of_professor
           FROM public.professor_login
          WHERE professor_id = $1 AND school = $2`,
        [professorId, school],
      ),
    ]);
    const person = faculty.find(item => item.professor_id === professorId);
    const login = loginResult.rows[0];
    if (!mentorResult.rowCount || !person || !login) return res.status(404).json({ error: 'Faculty mentor record not found.' });
    const { rows: assignments } = await pool.query(
      `SELECT team.group_id, submission.project_title,
              COALESCE(submission.domain, submission.project_area) AS domain,
              team.academic_session,
              jsonb_agg(jsonb_build_object('entryNumber', member.entry_number, 'name', member.student_name)
                ORDER BY member.member_order) AS team_members
         FROM public.project_mentor_assignments assignment
         JOIN public.project_mentor_allocation_runs run
           ON run.id = assignment.run_id AND run.status = 'PUBLISHED'
          AND run.school = assignment.school
          AND run.academic_session = assignment.academic_session
         JOIN public.project_mentor_teams team
           ON team.id = assignment.team_id
          AND team.school = assignment.school
          AND team.academic_session = assignment.academic_session
         JOIN public.project_submission_form1 submission ON submission.team_id = team.id
         LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
        WHERE assignment.professor_id = $1 AND assignment.school = $2
          AND assignment.status = 'ALLOCATED'
        GROUP BY team.id, submission.id
        ORDER BY team.academic_session DESC, submission.submitted_at`,
      [professorId, school],
    );
    const { rows: form2Submissions } = await pool.query(
      `SELECT submission.window_id, submission.entry_number, submission.name,
              submission.project_title, submission.description_in_details,
              submission.project_area, submission.member1_name, submission.member1_entry,
              submission.member2_name, submission.member2_entry,
              submission.member3_name, submission.member3_entry,
              submission.submitted_at, submission.session_year, submission.team_name,
              submission.num_members, submission.team_id, submission.group_id,
              submission.academic_session, submission.domain, submission.subdomain,
              submission.mentor_faculty
         FROM public.project_submission_form2 submission
        WHERE submission.school = $3
          AND (
            EXISTS (
              SELECT 1
                FROM public.project_mentor_teams assigned_team
                JOIN public.project_mentor_assignments assignment
                  ON assignment.team_id = assigned_team.id
                 AND assignment.school = assigned_team.school
                 AND assignment.academic_session = assigned_team.academic_session
                 AND assignment.professor_id = $1
                 AND assignment.status = 'ALLOCATED'
                JOIN public.project_mentor_allocation_runs run
                  ON run.id = assignment.run_id
                 AND run.school = assignment.school
                 AND run.academic_session = assignment.academic_session
                 AND run.status = 'PUBLISHED'
               WHERE assigned_team.id = submission.team_id
                 AND assigned_team.school = submission.school
                 AND assigned_team.academic_session::text = submission.academic_session
            )
            OR (
              submission.team_id IS NULL
              AND
              LOWER(BTRIM(submission.mentor_faculty)) = LOWER(BTRIM($2))
              AND NOT EXISTS (
                SELECT 1
                  FROM public.professor_login other_professor
                 WHERE other_professor.school = $3
                   AND other_professor.professor_id <> $1
                   AND LOWER(BTRIM(other_professor.name_of_professor)) = LOWER(BTRIM($2))
              )
            )
          )
        ORDER BY submission.submitted_at DESC NULLS LAST,
                 submission.team_name, submission.entry_number`,
      [professorId, login.name_of_professor, school],
    );
    res.json({
      data: {
        professorId: person.professor_id,
        professorName: person.professor_name,
        domains: extractDomains(mentorResult.rows[0].domains),
        maxTeams: person.max_teams,
        isAvailable: person.is_available,
        currentLoad: person.current_load,
        assignments,
        form2Submissions,
      },
    });
  }));

  app.get('/student/project-mentor/form2', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    await writeForm2Submission(req, res, 'GET', pool);
  }));

  app.post('/student/project-mentor/form2', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    await writeForm2Submission(req, res, 'POST', pool);
  }));

  app.put('/student/project-mentor/form2', requireAuth, requireStudent, asyncRoute(async (req, res) => {
    await writeForm2Submission(req, res, 'PUT', pool);
  }));
}

export function registerProjectMentorRoutes(app, { pool, requireAuth, requireStudent }) {
  addRoutes(app, pool, requireAuth, requireStudent);
}
