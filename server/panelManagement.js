import {
  acquireProjectForm1EligibilityLock,
  getProjectForm1WindowState,
  getProjectPanelBatchSummary,
} from './projectForm1Eligibility.js';

const PANEL_CONFIG = {
  project: {
    kind: 'PROJECT',
    roleCode: 'PROJECT_COORDINATOR',
    permission: 'MANAGE_PROJECT_TEAMS',
    batchTable: 'project_panel_batches',
    panelTable: 'project_panels',
    memberTable: 'project_panel_members',
    studentTable: 'project_panel_students',
    facultySource: 'panel_table_list',
    facultyNameColumn: 'name_of_professor',
  },
  internship: {
    kind: 'INTERNSHIP',
    roleCode: 'INTERNSHIP_COORDINATOR',
    permission: 'MANAGE_INTERNSHIP_PANELS',
    batchTable: 'internship_panel_batches',
    panelTable: 'internship_panels',
    memberTable: 'internship_panel_members',
    studentTable: 'internship_panel_students',
    facultySource: 'professor_login',
    facultyNameColumn: 'name_of_professor',
  },
};

function getConfig(value) {
  return typeof value === 'string' ? PANEL_CONFIG[value.toLowerCase()] : undefined;
}

function isValidYear(year) {
  return typeof year === 'string' && /^\d{4}$/.test(year);
}

function validIdentityPart(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function createPanelCsv(batch) {
  const rows = [[
    'Panel ID',
    'Panel Name',
    'Faculty Members',
    'Panel Chair',
    'Student Name',
    'Student Registration Number',
  ]];

  for (const panel of batch.panels) {
    const faculty = panel.faculty
      .map(member => `${member.name} (${member.professorId})`)
      .join('; ');
    const chair = panel.faculty.find(member => member.isChair);
    const students = panel.students.length ? panel.students : [{ name: '', entryNumber: '' }];
    for (const student of students) {
      rows.push([
        panel.id,
        panel.panelName,
        faculty,
        chair ? `${chair.name} (${chair.professorId})` : '',
        student.name,
        student.entryNumber,
      ]);
    }
  }
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Thrown by generateAssignments for a faculty count that cannot form valid panels. Routes map it to 400. */
export class PanelDistributionError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'PanelDistributionError';
    this.code = code;
  }
}

// A faculty count n forms floor(n/k) panels (same as Panel_Creation.py). The n mod k leftover
// members are spread round-robin, so every panel ends with k or k+1 members only when
// n mod k <= floor(n/k). Panel_Creation.py has no k+1 cap; the cap comes from validatePanelEdits.
export function isValidFacultyCount(facultyCount, facultyPerPanel) {
  return facultyCount >= facultyPerPanel &&
    facultyCount % facultyPerPanel <= Math.floor(facultyCount / facultyPerPanel);
}

function formatRange(low, high, open) {
  if (open) return `${low} or more`;
  return low === high ? `${low}` : `${low}–${high}`;
}

function facultyCountMessage(facultyCount, facultyPerPanel) {
  const valid = count => isValidFacultyCount(count, facultyPerPanel);
  let lowEnd = facultyCount;
  while (lowEnd > facultyPerPanel && !valid(lowEnd)) lowEnd -= 1;
  let lowStart = lowEnd;
  while (lowStart - 1 >= facultyPerPanel && valid(lowStart - 1)) lowStart -= 1;
  let highStart = facultyCount;
  while (!valid(highStart)) highStart += 1;
  const cap = facultyPerPanel * (facultyPerPanel + 1);
  let highEnd = highStart;
  while (highEnd < cap && valid(highEnd + 1)) highEnd += 1;
  return `${facultyCount} faculty can't form panels of ${facultyPerPanel}–${facultyPerPanel + 1}; select ` +
    `${formatRange(lowStart, lowEnd)} or ${formatRange(highStart, highEnd, highEnd >= cap)} faculty.`;
}

export function generateAssignments(facultyIds, students, facultyPerPanel, allocationKind = 'INTERNSHIP') {
  const panelCount = Math.floor(facultyIds.length / facultyPerPanel);
  if (!panelCount) throw new PanelDistributionError('Not enough faculty to form a panel.', 'INSUFFICIENT_FACULTY');
  if (!isValidFacultyCount(facultyIds.length, facultyPerPanel))
    throw new PanelDistributionError(facultyCountMessage(facultyIds.length, facultyPerPanel), 'INVALID_FACULTY_COUNT');

  const panels = Array.from({ length: panelCount }, (_, index) => ({
    panelNumber: index + 1,
    panelName: `Panel ${index + 1}`,
    facultyIds: [],
    students: [],
    teams: [],
  }));

  let facultyIndex = 0;
  for (const panel of panels) {
    for (let count = 0; count < facultyPerPanel; count += 1) {
      panel.facultyIds.push(facultyIds[facultyIndex]);
      facultyIndex += 1;
    }
  }
  let remainderIndex = 0;
  while (facultyIndex < facultyIds.length) {
    panels[remainderIndex % panelCount].facultyIds.push(facultyIds[facultyIndex]);
    remainderIndex += 1;
    facultyIndex += 1;
  }
  students.forEach((student, index) => {
    const panel = panels[index % panelCount];
    if (allocationKind === 'PROJECT') {
      panel.teams.push(student);
      panel.students.push(...student.members);
    } else {
      panel.students.push(student);
    }
  });
  return panels;
}

export function normalizeProjectTeams(rows, school, year) {
  const teams = rows.map(row => {
    const members = Array.isArray(row.members) ? row.members : [];
    if (String(row.school) !== school || String(row.academic_session) !== year) {
      throw new Error(`Project team ${row.group_id ?? row.team_id} does not match the requested school and year.`);
    }
    if (Number(row.submission_count) !== 1) {
      throw new Error(`Project team ${row.group_id ?? row.team_id} must have exactly one Form-1 submission.`);
    }
    if (members.length < 1 || members.length > 3 || members.some(member =>
      !validIdentityPart(member.entry_number) || member.entry_number.length > 20 ||
      !validIdentityPart(member.name) || member.name.length > 150)) {
      throw new Error(`Project team ${row.group_id ?? row.team_id} must have one to three valid members.`);
    }
    const entryNumbers = members.map(member => member.entry_number);
    if (new Set(entryNumbers).size !== entryNumbers.length) {
      throw new Error(`Project team ${row.group_id ?? row.team_id} contains duplicate members.`);
    }
    return {
      teamId: String(row.team_id),
      groupId: row.group_id,
      members: members.map(member => ({
        entry_number: member.entry_number,
        name: member.name,
        member_order: member.member_order,
      })),
    };
  });
  const ids = teams.map(team => team.teamId);
  if (new Set(ids).size !== ids.length) throw new Error('A submitted project team was returned more than once.');
  const allEntries = teams.flatMap(team => team.members.map(member => member.entry_number));
  if (new Set(allEntries).size !== allEntries.length)
    throw new Error('A student is present in more than one submitted project team for this year.');
  return teams;
}

async function loadBatch(db, config, school, year) {
  const { rows: batchRows } = await db.query(
    `SELECT batch.id, batch.session_year, batch.status,
            batch.faculty_per_panel, batch.max_faculty_per_panel,
            batch.created_at, batch.updated_at, batch.finalized_at,
            batch.finalized_by, batch.allocation_file_id,
            ${config.kind === 'PROJECT' ? 'batch.project_team_allocation_enabled' : 'FALSE'} AS project_team_allocation_enabled,
            file.file_name AS allocation_file_name
       FROM public.${config.batchTable} batch
       LEFT JOIN public.panel_allocation_files file
         ON file.id = batch.allocation_file_id
      WHERE batch.school = $1 AND batch.session_year = $2`,
    [school, year],
  );
  if (!batchRows.length) return null;

  const batch = batchRows[0];
  // Sequential: `db` may be a single transaction client, which must not
  // receive a query while another is in flight.
  const panelResult = await db.query(
      `SELECT id, panel_number, panel_name
         FROM public.${config.panelTable}
        WHERE batch_id = $1
        ORDER BY panel_number`,
      [batch.id],
    );
  const memberResult = await db.query(
      `SELECT member.panel_id, member.professor_id, member.member_order,
              member.is_chair, professor.name_of_professor
         FROM public.${config.memberTable} member
         JOIN public.professor_login professor USING (professor_id)
        WHERE member.batch_id = $1
        ORDER BY member.panel_id, member.member_order`,
      [batch.id],
    );
  const studentResult = await db.query(
      `SELECT assignment.panel_id, assignment.entry_number,
              assignment.student_order, student.name
         FROM public.${config.studentTable} assignment
         LEFT JOIN LATERAL (
                SELECT login.name
                  FROM public.student_login login
                 WHERE upper(btrim(login.entry_number)) = upper(btrim(assignment.entry_number))
                 ORDER BY login.entry_number
                 LIMIT 1
              ) student ON TRUE
        WHERE assignment.batch_id = $1
        ORDER BY assignment.panel_id, assignment.student_order`,
      [batch.id],
    );
  const teamResult = config.kind === 'PROJECT' && batch.project_team_allocation_enabled
      ? await db.query(
        `SELECT assignment.panel_id, team.id AS team_id, team.group_id,
                member.entry_number, member.student_name, member.member_order
           FROM public.project_panel_team_assignments assignment
           JOIN public.project_mentor_teams team ON team.id = assignment.team_id
           JOIN public.project_panel_team_assignment_members member
             ON member.batch_id = assignment.batch_id
            AND member.panel_id = assignment.panel_id
            AND member.team_id = assignment.team_id
          WHERE assignment.batch_id = $1
          ORDER BY assignment.panel_id, assignment.team_order, member.member_order`,
        [batch.id],
      )
      : { rows: [] };

  const panels = panelResult.rows.map(panel => {
    const faculty = memberResult.rows
      .filter(member => String(member.panel_id) === String(panel.id))
      .map(member => ({
        professorId: member.professor_id,
        name: member.name_of_professor,
        order: member.member_order,
        isChair: member.is_chair,
      }));
    const students = studentResult.rows
      .filter(student => String(student.panel_id) === String(panel.id))
      .map(student => ({
        entryNumber: student.entry_number,
        name: student.name ?? 'Student',
        order: student.student_order,
      }));
    const panelTeamRows = teamResult.rows.filter(team => String(team.panel_id) === String(panel.id));
    const teamsById = new Map();
    for (const row of panelTeamRows) {
      const teamId = String(row.team_id);
      if (!teamsById.has(teamId)) teamsById.set(teamId, {
        teamId,
        groupId: row.group_id,
        members: [],
      });
      teamsById.get(teamId).members.push({
        entryNumber: row.entry_number,
        name: row.student_name,
        order: row.member_order,
      });
    }
    const teams = [...teamsById.values()];
    const assignedStudents = batch.project_team_allocation_enabled
      ? teams.flatMap(team => team.members)
      : students;
    return {
      id: String(panel.id),
      panelNumber: panel.panel_number,
      panelName: panel.panel_name,
      faculty,
      students: assignedStudents,
      teams,
      chairProfessorId: faculty.find(member => member.isChair)?.professorId ?? null,
      facultyCount: faculty.length,
      studentCount: assignedStudents.length,
    };
  });
  const assignedFacultyCount = new Set(panels.flatMap(panel => panel.faculty.map(member => member.professorId))).size;
  const studentCount = panels.reduce((total, panel) => total + panel.studentCount, 0);

  return {
    id: String(batch.id),
    panelKind: config.kind,
    sessionYear: batch.session_year,
    status: batch.status,
    projectTeamAllocationEnabled: config.kind === 'PROJECT' && batch.project_team_allocation_enabled === true,
    facultyPerPanel: batch.faculty_per_panel,
    maxFacultyPerPanel: batch.max_faculty_per_panel,
    createdAt: batch.created_at,
    updatedAt: batch.updated_at,
    finalizedAt: batch.finalized_at,
    finalizedBy: batch.finalized_by,
    allocationFileId: batch.allocation_file_id ? String(batch.allocation_file_id) : null,
    allocationFileName: batch.allocation_file_name,
    panels,
    stats: {
      panelCount: panels.length,
      facultyCount: assignedFacultyCount,
      studentCount,
      averageFacultyPerPanel: panels.length ? Number((assignedFacultyCount / panels.length).toFixed(1)) : 0,
      averageStudentsPerPanel: panels.length ? Number((studentCount / panels.length).toFixed(1)) : 0,
    },
  };
}

async function projectTeamSnapshotIsConsistent(db, batchId) {
  const { rows } = await db.query(
    `SELECT
       NOT EXISTS (
         SELECT 1
           FROM public.project_panel_team_assignments assignment
           LEFT JOIN public.project_panel_team_assignment_members member
             ON member.batch_id = assignment.batch_id
            AND member.panel_id = assignment.panel_id
            AND member.team_id = assignment.team_id
          WHERE assignment.batch_id = $1
          GROUP BY assignment.batch_id, assignment.panel_id, assignment.team_id
         HAVING COUNT(member.entry_number) NOT BETWEEN 1 AND 3
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.project_panel_team_assignment_members member
           LEFT JOIN public.project_panel_students student
             ON student.batch_id = member.batch_id
            AND student.panel_id = member.panel_id
            AND student.entry_number = member.entry_number
          WHERE member.batch_id = $1 AND student.id IS NULL
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.project_panel_students student
          WHERE student.batch_id = $1
            AND NOT EXISTS (
              SELECT 1
                FROM public.project_panel_team_assignment_members member
               WHERE member.batch_id = student.batch_id
                 AND member.panel_id = student.panel_id
                 AND member.entry_number = student.entry_number
            )
       ) AS snapshot_valid`,
    [batchId],
  );
  return rows[0]?.snapshot_valid === true;
}

async function managerAuthorization(req, res, next, pool, config) {
  const user = req.user;
  const userRoles = Array.isArray(user?.roles) ? user.roles : [];
  const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
  const professorId = validIdentityPart(user?.professorId) ? user.professorId.trim() : '';
  const school = validIdentityPart(user?.school) ? user.school.trim() : '';
  const year = req.panelYear;
  if (user?.role !== 'professor' || userRoles.includes('HOD') || !professorId || !school || !isValidYear(year) ||
      !userRoles.includes(config.roleCode) || !permissions.includes(config.permission)) {
    return res.status(403).json({ error: `Requires an active ${config.roleCode} assignment and ${config.permission} permission.` });
  }
  req.panelProfessorId = professorId;
  req.panelSchool = school;

  try {
    const { rows } = await pool.query(
      `SELECT 1
         FROM public.professor_role_assignments
        WHERE professor_id = $1 AND school = $2
          AND role_code = $3 AND is_active = TRUE
          AND (session_year = $4 OR session_year IS NULL)
        LIMIT 1`,
      [professorId, school, config.roleCode, year],
    );
    if (!rows.length) return res.status(403).json({ error: `No active ${config.roleCode} assignment for this school and year.` });
    next();
  } catch (error) {
    console.error(`[PANEL_AUTH] ${config.roleCode} verification failed:`, error.message);
    res.status(500).json({ error: 'Unable to verify panel management access.' });
  }
}

function panelKindMiddleware(req, res, next) {
  const config = getConfig(req.params.kind);
  if (!config) return res.status(404).json({ error: 'Unknown panel type.' });
  req.panelConfig = config;
  next();
}

function yearMiddleware(req, res, next) {
  const year = req.params.year ?? req.query.year;
  if (!isValidYear(year)) return res.status(400).json({ error: 'Session year must be four digits.' });
  req.panelYear = year;
  next();
}

async function loadOptions(db, config, school, year) {
  // Sequential: `db` may be a single transaction client.
  let facultyResult;
  if (config.kind === 'PROJECT') {
    facultyResult = await db.query(
      `SELECT DISTINCT professor_id, name_of_professor, school, status
         FROM public.panel_table_list
        WHERE school = $1
        ORDER BY name_of_professor, professor_id`,
      [school],
    );
  } else {
    facultyResult = await db.query(
      `SELECT professor_id, name_of_professor, school,
              NULL::varchar AS status
         FROM public.professor_login
        WHERE school = $1
        ORDER BY name_of_professor, professor_id`,
      [school],
    );
  }
  if (config.kind === 'PROJECT') {
    const teamResult = await db.query(
        `SELECT team.id::varchar AS team_id, team.group_id, team.school,
                team.academic_session::varchar AS academic_session,
                submitted.submission_count,
                COALESCE(
                  json_agg(json_build_object(
                    'entry_number', member.entry_number,
                    'name', member.student_name,
                    'member_order', member.member_order
                  ) ORDER BY member.member_order) FILTER (WHERE member.id IS NOT NULL),
                  '[]'::json
                ) AS members
           FROM public.project_mentor_teams team
           JOIN (
             SELECT team_id, COUNT(*)::integer AS submission_count
               FROM public.project_submission_form1
              WHERE team_id IS NOT NULL AND session_year = $2
              GROUP BY team_id
           ) submitted ON submitted.team_id = team.id
           LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
          WHERE team.school = $1 AND team.academic_session = $2::integer
          GROUP BY team.id, team.group_id, team.school, team.academic_session, submitted.submission_count
          ORDER BY team.group_id, team.id`,
        [school, year],
      );
    const teams = normalizeProjectTeams(teamResult.rows, school, year);
    return {
      faculty: facultyResult.rows,
      teams,
      students: teams.flatMap(team => team.members),
    };
  }
  const studentResult = await db.query(
    `SELECT entry_number, name
       FROM public.student_login
      WHERE school = $1 AND entry_number ILIKE $2
      ORDER BY entry_number`,
    [school, `${year.slice(-2)}%`],
  );
  return { faculty: facultyResult.rows, students: studentResult.rows, teams: [] };
}

export function validatePanelEdits(panels, batch) {
  if (!Array.isArray(panels) || panels.length !== batch.panels.length)
    return 'Panel count cannot be changed after generation.';
  const existingPanelNumbers = new Set(batch.panels.map(panel => panel.panelNumber));
  const seenPanels = new Set();
  const seenFaculty = new Set();
  for (const panel of panels) {
    if (!panel || typeof panel !== 'object' || Array.isArray(panel))
      return 'Each panel must be an object.';
    if (!Number.isInteger(panel.panelNumber) || !existingPanelNumbers.has(panel.panelNumber) || seenPanels.has(panel.panelNumber))
      return 'Panel numbers must match the generated panels.';
    seenPanels.add(panel.panelNumber);
    if (!Array.isArray(panel.faculty) || panel.faculty.length < batch.facultyPerPanel)
      return `Panel ${panel.panelNumber} must have at least ${batch.facultyPerPanel} faculty members.`;
    if (panel.faculty.length > batch.maxFacultyPerPanel)
      return `Panel ${panel.panelNumber} exceeds the maximum of ${batch.maxFacultyPerPanel} faculty members.`;
    let chairCount = 0;
    for (const member of panel.faculty) {
      if (!member || typeof member.professorId !== 'string' || seenFaculty.has(member.professorId))
        return 'Each faculty member can be assigned to only one panel.';
      seenFaculty.add(member.professorId);
      if (member.isChair === true) chairCount += 1;
    }
    if (chairCount !== 1) return `Panel ${panel.panelNumber} must have exactly one chair.`;
  }
  return null;
}

const MAX_MOVES_PER_REQUEST = 500;
const ENTRY_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9/_-]{0,49}$/;

export function parseInternshipMoves(body) {
  const moves = body?.moves;
  if (!Array.isArray(moves) || !moves.length) return { error: 'moves must be a non-empty array.' };
  if (moves.length > MAX_MOVES_PER_REQUEST) return { error: `At most ${MAX_MOVES_PER_REQUEST} moves are allowed per request.` };
  const seen = new Set();
  const parsed = [];
  for (const move of moves) {
    if (!move || typeof move !== 'object' || Array.isArray(move)) return { error: 'Each move must be an object.' };
    if (typeof move.entryNumber !== 'string' || !ENTRY_NUMBER_PATTERN.test(move.entryNumber))
      return { error: 'Each move needs a valid entryNumber.' };
    if (!Number.isInteger(move.toPanelNumber) || move.toPanelNumber < 1)
      return { error: 'toPanelNumber must be a positive integer.' };
    if (seen.has(move.entryNumber)) return { error: 'A student can appear only once in a request.' };
    seen.add(move.entryNumber);
    parsed.push({ entryNumber: move.entryNumber, toPanelNumber: move.toPanelNumber });
  }
  return { moves: parsed };
}

// Pure planner. Moved students are appended to the target panel in request
// order; remaining students keep their relative order; orders are renumbered
// from 1 in every affected panel.
export function planInternshipMoves(panelRows, studentRows, moves) {
  const panelIdByNumber = new Map(panelRows.map(panel => [panel.panel_number, String(panel.id)]));
  const numberByPanelId = new Map(panelRows.map(panel => [String(panel.id), panel.panel_number]));
  const current = new Map(studentRows.map(row => [row.entry_number, String(row.panel_id)]));
  const lists = new Map(panelRows.map(panel => [String(panel.id), []]));
  for (const row of studentRows) lists.get(String(row.panel_id))?.push(row.entry_number);

  const applied = [];
  const affected = new Set();
  for (const move of moves) {
    const from = current.get(move.entryNumber);
    if (from === undefined) return { error: `Student ${move.entryNumber} is not assigned in this panel set.` };
    const to = panelIdByNumber.get(move.toPanelNumber);
    if (to === undefined) return { error: `Panel ${move.toPanelNumber} does not exist in this panel set.` };
    if (to === from) continue;
    lists.set(from, lists.get(from).filter(entry => entry !== move.entryNumber));
    lists.get(to).push(move.entryNumber);
    current.set(move.entryNumber, to);
    affected.add(from);
    affected.add(to);
    applied.push({
      entryNumber: move.entryNumber,
      fromPanelNumber: numberByPanelId.get(from),
      toPanelNumber: move.toPanelNumber,
    });
  }
  const placements = [];
  for (const panelId of affected) {
    lists.get(panelId).forEach((entryNumber, index) =>
      placements.push({ entryNumber, panelId, studentOrder: index + 1 }));
  }
  return { placements, applied, affectedPanelIds: [...affected] };
}


// Entry numbers differ in letter case between student_login and the team snapshots.
const normalizeEntryKey = value => String(value ?? '').trim().toUpperCase();

// Safe diagnostic summary of a database error. Never includes `detail`, which carries key values.
function describePanelError(error) {
  const column = typeof error?.detail === 'string'
    ? /^Key \(([^)]+)\)=/.exec(error.detail)?.[1]
    : undefined;
  const message = String(error?.message ?? '')
    .replace(/\b\d{2}[A-Za-z]{2,}\d{3}\b/g, '***')
    .slice(0, 300);
  return {
    code: error?.code,
    constraint: error?.constraint,
    table: error?.table,
    column,
    message,
  };
}

function isSchemaMissing(error) {
  return error?.code === '42P01' || error?.code === '42703';
}

function sendProjectSchemaPending(res, subject = 'Project panel allocation') {
  return res.status(503).json({
    error: `${subject} is unavailable: schema migration pending (a pending database update must be applied by an administrator).`,
    code: 'SCHEMA_MIGRATION_PENDING',
  });
}

export function parseProjectMoves(body) {
  const moves = body?.moves;
  if (!Array.isArray(moves) || !moves.length) return { error: 'moves must be a non-empty array.' };
  if (moves.length > MAX_MOVES_PER_REQUEST) return { error: `At most ${MAX_MOVES_PER_REQUEST} moves are allowed per request.` };
  const seen = new Set();
  const parsed = [];
  for (const move of moves) {
    if (!move || typeof move !== 'object' || Array.isArray(move)) return { error: 'Each move must be an object.' };
    const raw = move.teamId;
    const teamId = typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : raw;
    if (typeof teamId !== 'string' || !/^[1-9]\d{0,17}$/.test(teamId))
      return { error: 'Each move needs a valid teamId.' };
    if (!Number.isInteger(move.toPanelNumber) || move.toPanelNumber < 1)
      return { error: 'toPanelNumber must be a positive integer.' };
    if (seen.has(teamId)) return { error: 'A team can appear only once in a request.' };
    seen.add(teamId);
    parsed.push({ teamId, toPanelNumber: move.toPanelNumber });
  }
  return { moves: parsed };
}

// Pure planner. Whole teams move; moved teams are appended to the target panel
// in request order; other teams keep their relative order. Team and student
// orders are renumbered from 1 in every affected panel (students follow team
// order, then member order).
export function planProjectMoves(panelRows, teamRows, memberRows, moves) {
  const panelIdByNumber = new Map(panelRows.map(panel => [panel.panel_number, String(panel.id)]));
  const numberByPanelId = new Map(panelRows.map(panel => [String(panel.id), panel.panel_number]));
  const current = new Map(teamRows.map(row => [String(row.team_id), String(row.panel_id)]));
  const lists = new Map(panelRows.map(panel => [String(panel.id), []]));
  for (const row of teamRows) lists.get(String(row.panel_id))?.push(String(row.team_id));
  const membersByTeam = new Map();
  for (const row of memberRows) {
    const key = String(row.team_id);
    if (!membersByTeam.has(key)) membersByTeam.set(key, []);
    membersByTeam.get(key).push(row);
  }
  for (const list of membersByTeam.values()) list.sort((a, b) => a.member_order - b.member_order);

  const applied = [];
  const movedTeamIds = [];
  const affected = new Set();
  for (const move of moves) {
    const from = current.get(move.teamId);
    if (from === undefined) return { error: `Team ${move.teamId} is not assigned in this panel set.` };
    const to = panelIdByNumber.get(move.toPanelNumber);
    if (to === undefined) return { error: `Panel ${move.toPanelNumber} does not exist in this panel set.` };
    if (to === from) continue;
    lists.set(from, lists.get(from).filter(id => id !== move.teamId));
    lists.get(to).push(move.teamId);
    current.set(move.teamId, to);
    affected.add(from);
    affected.add(to);
    movedTeamIds.push(move.teamId);
    applied.push({
      teamId: move.teamId,
      fromPanelNumber: numberByPanelId.get(from),
      toPanelNumber: move.toPanelNumber,
    });
  }
  const teamPlacements = [];
  const studentPlacements = [];
  for (const panelId of affected) {
    let studentOrder = 0;
    lists.get(panelId).forEach((teamId, index) => {
      teamPlacements.push({ teamId, panelId, teamOrder: index + 1 });
      for (const member of membersByTeam.get(teamId) ?? [])
        studentPlacements.push({ entryNumber: member.entry_number, panelId, studentOrder: ++studentOrder });
    });
  }
  return { teamPlacements, studentPlacements, applied, movedTeamIds, affectedPanelIds: [...affected] };
}

function audit(db, req, config, action, year, details) {
  return db.query(
    `INSERT INTO public.panel_audit_logs
       (actor_professor_id, panel_kind, school, session_year, action, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [req.panelProfessorId ?? req.user.professorId, config.kind, req.panelSchool ?? req.user.school, year, action, JSON.stringify(details)],
  );
}

async function acquirePanelLock(client, config, school, year) {
  await client.query(
    'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
    [`panels:${config.kind}`, `${school}:${year}`],
  );
}

// A failed COMMIT acknowledgement leaves the outcome unknown. Likewise, a
// failed rollback must not return a potentially open transaction to the pool.
function panelTransaction(client) {
  let state = 'IDLE';
  let discardError;
  return {
    async begin() {
      state = 'UNKNOWN';
      try {
        await client.query('BEGIN');
        state = 'OPEN';
      } catch (error) {
        discardError = error;
        throw error;
      }
    },
    async commit() {
      if (state !== 'OPEN') throw new Error('Panel transaction is not open.');
      state = 'UNKNOWN';
      try {
        await client.query('COMMIT');
        state = 'CLOSED';
      } catch (error) {
        discardError = error;
        throw error;
      }
    },
    async rollback() {
      if (state !== 'OPEN') return;
      state = 'UNKNOWN';
      try {
        await client.query('ROLLBACK');
        state = 'CLOSED';
      } catch (error) {
        discardError = error;
        throw error;
      }
    },
    async rollbackAfterFailure() {
      try {
        await this.rollback();
      } catch (error) {
        discardError = error;
        return error;
      }
      return null;
    },
    release() {
      client.release(discardError);
    },
  };
}

function addRoutes(app, pool, requireAuth) {
  const managerGate = (req, res, next) =>
    managerAuthorization(req, res, next, pool, req.panelConfig);

  app.get('/panel-management/:kind/options',
    requireAuth, panelKindMiddleware, yearMiddleware, managerGate, async (req, res) => {
      const year = req.panelYear;
      try {
        const data = await loadOptions(pool, req.panelConfig, req.user.school.trim(), year);
        res.json({ data });
      } catch (error) {
        console.error(`[GET /panel-management/${req.panelConfig.kind}/options]`, error.message);
        if (isSchemaMissing(error) && req.panelConfig.kind === 'PROJECT') return sendProjectSchemaPending(res);
        res.status(500).json({ error: 'Failed to load faculty and student lists.' });
      }
    },
  );

  app.get('/panel-management/:kind',
    requireAuth, panelKindMiddleware, yearMiddleware, managerGate, async (req, res) => {
      const year = req.panelYear;
      try {
        res.json({ data: await loadBatch(pool, req.panelConfig, req.user.school.trim(), year) });
      } catch (error) {
        console.error(`[GET /panel-management/${req.panelConfig.kind}]`, error.message);
        if (isSchemaMissing(error) && req.panelConfig.kind === 'PROJECT') return sendProjectSchemaPending(res);
        res.status(500).json({ error: 'Failed to fetch panel assignments.' });
      }
    },
  );

  app.post('/panel-management/:kind/:year/generate',
    requireAuth, panelKindMiddleware, yearMiddleware, managerGate, async (req, res) => {
      const { facultyIds, facultyPerPanel } = req.body ?? {};
      if (!Number.isInteger(facultyPerPanel) || facultyPerPanel < 1)
        return res.status(400).json({ error: 'facultyPerPanel must be a positive integer.' });
      if (!Array.isArray(facultyIds) || facultyIds.some(id => typeof id !== 'string' || !id) ||
          new Set(facultyIds).size !== facultyIds.length)
        return res.status(400).json({ error: 'Select unique faculty members before generating panels.' });

      const config = req.panelConfig;
      const year = req.panelYear;
      const school = req.user.school.trim();
      const client = await pool.connect();
      const transaction = panelTransaction(client);
      try {
        await transaction.begin();
        if (config.kind === 'PROJECT') {
          // The shared lock must be acquired before the candidate reads. Under
          // READ COMMITTED, those reads then see changes committed by an
          // in-flight Form-1 submission before it released the same lock.
          await acquireProjectForm1EligibilityLock(client, req.user.school, year);
          const windowState = await getProjectForm1WindowState(client, school, year);
          if (!windowState.exists || windowState.hasUnclosedWindow) {
            await transaction.rollback();
            return res.status(409).json({
              error: !windowState.exists
                ? 'Project panels can be generated only after a Project Form-1 window has closed.'
                : 'All Project Form-1 windows for this school and year must be closed before panel generation.',
            });
          }
        }
        await acquirePanelLock(client, config, school, year);
        const { rows: existing } = await client.query(
          `SELECT id FROM public.${config.batchTable}
            WHERE school = $1 AND session_year = $2
            FOR UPDATE`,
          [school, year],
        );
        if (existing.length) {
          await transaction.rollback();
          return res.status(409).json({ error: 'Panels already exist for this year. Review the saved panels instead of generating them again.' });
        }

        const options = await loadOptions(client, config, school, year);
        const availableFaculty = new Set(options.faculty.map(row => row.professor_id));
        if (facultyIds.some(id => !availableFaculty.has(id))) {
          await transaction.rollback();
          return res.status(400).json({ error: 'One or more selected faculty members are not available in this school.' });
        }
        if (facultyIds.length < facultyPerPanel) {
          await transaction.rollback();
          return res.status(400).json({ error: `Select at least ${facultyPerPanel} faculty members to create a panel.` });
        }

        // Validates the faculty distribution before the first INSERT.
        let assignments;
        try {
          assignments = generateAssignments(
            facultyIds,
            config.kind === 'PROJECT' ? options.teams : options.students,
            facultyPerPanel,
            config.kind,
          );
        } catch (error) {
          if (!(error instanceof PanelDistributionError)) throw error;
          await transaction.rollback();
          return res.status(400).json({ error: error.message });
        }
        const maxFacultyPerPanel = facultyPerPanel + 1;
        const { rows: batchRows } = await client.query(
          `INSERT INTO public.${config.batchTable}
             (school, session_year, created_by, faculty_per_panel, max_faculty_per_panel${config.kind === 'PROJECT' ? ', project_team_allocation_enabled' : ''})
           VALUES ($1, $2, $3, $4, $5${config.kind === 'PROJECT' ? ', TRUE' : ''})
           RETURNING id`,
          [school, year, req.panelProfessorId, facultyPerPanel, maxFacultyPerPanel],
        );
        const batchId = batchRows[0].id;

        for (const panel of assignments) {
          const { rows: panelRows } = await client.query(
            `INSERT INTO public.${config.panelTable} (batch_id, panel_number, panel_name)
             VALUES ($1, $2, $3) RETURNING id`,
            [batchId, panel.panelNumber, panel.panelName],
          );
          const panelId = panelRows[0].id;
          for (const [index, professorId] of panel.facultyIds.entries()) {
            await client.query(
              `INSERT INTO public.${config.memberTable}
                 (batch_id, panel_id, professor_id, member_order, is_chair)
               VALUES ($1, $2, $3, $4, $5)`,
              [batchId, panelId, professorId, index + 1, index === 0],
            );
          }
          for (const [index, student] of panel.students.entries()) {
            await client.query(
              `INSERT INTO public.${config.studentTable}
                 (batch_id, panel_id, entry_number, student_order)
               VALUES ($1, $2, $3, $4)`,
              [batchId, panelId, student.entry_number, index + 1],
            );
          }
          if (config.kind === 'PROJECT') {
            for (const [index, team] of panel.teams.entries()) {
              await client.query(
                `INSERT INTO public.project_panel_team_assignments
                   (batch_id, panel_id, team_id, team_order)
                 VALUES ($1, $2, $3, $4)`,
                [batchId, panelId, team.teamId, index + 1],
              );
              for (const member of team.members) {
                await client.query(
                  `INSERT INTO public.project_panel_team_assignment_members
                     (batch_id, panel_id, team_id, entry_number, student_name, member_order)
                   VALUES ($1, $2, $3, $4, $5, $6)`,
                  [batchId, panelId, team.teamId, member.entry_number, member.name, member.member_order],
                );
              }
            }
          }
        }
        await audit(client, req, config, 'GENERATE', year, {
          panelCount: assignments.length,
          facultyCount: facultyIds.length,
          studentCount: options.students.length,
          teamCount: config.kind === 'PROJECT' ? options.teams.length : undefined,
        });
        const data = await loadBatch(client, config, school, year);
        await transaction.commit();
        res.status(201).json({ data });
      } catch (error) {
        const rollbackError = await transaction.rollbackAfterFailure();
        if (rollbackError) console.error(`[POST /panel-management/${config.kind}/${year}/generate] rollback failed:`, rollbackError.message);
        console.error(`[POST /panel-management/${config.kind}/${year}/generate]`, describePanelError(error));
        if (isSchemaMissing(error) && config.kind === 'PROJECT') return sendProjectSchemaPending(res);
        res.status(500).json({ error: 'Failed to generate and save panels.' });
      } finally {
        transaction.release();
      }
    },
  );

  app.put('/panel-management/:kind/:year',
    requireAuth, panelKindMiddleware, yearMiddleware, managerGate, async (req, res) => {
      const config = req.panelConfig;
      const year = req.panelYear;
      const school = req.user.school.trim();
      // Optional D1 edit of the stored minimum. The maximum always follows as minimum + 1.
      const minimumEdit = req.body?.facultyPerPanel;
      const editsMinimum = minimumEdit !== undefined;
      if (editsMinimum && (!Number.isInteger(minimumEdit) || minimumEdit < 1))
        return res.status(400).json({ error: 'facultyPerPanel must be a positive integer.' });
      const client = await pool.connect();
      const transaction = panelTransaction(client);
      try {
        await transaction.begin();
        // READ COMMITTED (default), not REPEATABLE READ: a snapshot taken at the
        // advisory-lock SELECT predates a concurrent writer that holds the lock,
        // and the next write to rows it changed fails with SQLSTATE 40001. All
        // statements here run after the lock is held and writers are serialized,
        // so each sees the latest committed state.
        await acquirePanelLock(client, config, school, year);
        const { rows: batchRows } = await client.query(
          `SELECT id FROM public.${config.batchTable}
            WHERE school = $1 AND session_year = $2 AND status = 'DRAFT'
            FOR UPDATE`,
          [school, year],
        );
        if (!batchRows.length) {
          if (editsMinimum) {
            const { rows: finalized } = await client.query(
              `SELECT id FROM public.${config.batchTable}
                WHERE school = $1 AND session_year = $2 AND status = 'FINALIZED'`,
              [school, year],
            );
            if (finalized.length) {
              await transaction.rollback();
              return res.status(409).json({ error: 'Finalized panels are read-only. The minimum cannot be changed.' });
            }
          }
          await transaction.rollback();
          return res.status(404).json({ error: 'An editable draft panel set was not found.' });
        }
        const loadedBatch = await loadBatch(client, config, school, year);
        const previousMinimum = loadedBatch.facultyPerPanel;
        const previousMaximum = loadedBatch.maxFacultyPerPanel;
        const batch = editsMinimum
          ? { ...loadedBatch, facultyPerPanel: minimumEdit, maxFacultyPerPanel: minimumEdit + 1 }
          : loadedBatch;
        // Minimum-only edit: validate the saved panels against the new bounds.
        const editedPanels = editsMinimum && req.body.panels === undefined
          ? loadedBatch.panels.map(panel => ({
            panelNumber: panel.panelNumber,
            faculty: panel.faculty.map(member => ({ professorId: member.professorId, isChair: member.isChair })),
          }))
          : req.body?.panels;
        const validationError = validatePanelEdits(editedPanels, batch);
        if (validationError) {
          await transaction.rollback();
          return res.status(400).json({ error: validationError });
        }

        const allFacultyIds = editedPanels.flatMap(panel => panel.faculty.map(member => member.professorId));
        const available = await loadOptions(client, config, school, year);
        const availableIds = new Set(available.faculty.map(row => row.professor_id));
        if (allFacultyIds.some(id => !availableIds.has(id))) {
          await transaction.rollback();
          return res.status(400).json({ error: 'A faculty member is not available in this school.' });
        }

        await client.query(`DELETE FROM public.${config.memberTable} WHERE batch_id = $1`, [batch.id]);
        for (const panel of editedPanels) {
          const savedPanel = batch.panels.find(item => item.panelNumber === panel.panelNumber);
          for (const [index, member] of panel.faculty.entries()) {
            await client.query(
              `INSERT INTO public.${config.memberTable}
                 (batch_id, panel_id, professor_id, member_order, is_chair)
               VALUES ($1, $2, $3, $4, $5)`,
              [batch.id, savedPanel.id, member.professorId, index + 1, member.isChair === true],
            );
          }
        }
        if (editsMinimum) {
          await client.query(
            `UPDATE public.${config.batchTable}
                SET faculty_per_panel = $2, max_faculty_per_panel = $3, updated_at = NOW()
              WHERE id = $1`,
            [batch.id, minimumEdit, minimumEdit + 1],
          );
        } else {
          await client.query(
            `UPDATE public.${config.batchTable} SET updated_at = NOW() WHERE id = $1`,
            [batch.id],
          );
        }
        await audit(client, req, config, 'UPDATE', year, {
          panels: editedPanels.map(panel => ({
            panelNumber: panel.panelNumber,
            facultyIds: panel.faculty.map(member => member.professorId),
            chairProfessorId: panel.faculty.find(member => member.isChair)?.professorId,
          })),
          ...(editsMinimum ? {
            facultyPerPanel: { from: previousMinimum, to: minimumEdit },
            maxFacultyPerPanel: { from: previousMaximum, to: minimumEdit + 1 },
          } : {}),
        });
        const data = await loadBatch(client, config, school, year);
        await transaction.commit();
        res.json({ data });
      } catch (error) {
        const rollbackError = await transaction.rollbackAfterFailure();
        if (rollbackError) console.error(`[PUT /panel-management/${config.kind}/${year}] rollback failed:`, rollbackError.message);
        console.error(`[PUT /panel-management/${config.kind}/${year}]`, error.message);
        if (isSchemaMissing(error) && config.kind === 'PROJECT') return sendProjectSchemaPending(res);
        res.status(500).json({ error: 'Failed to save panel modifications.' });
      } finally {
        transaction.release();
      }
    },
  );

  // Manual placement after generation. DRAFT batches only. The Internship branch
  // moves single students; the Project branch moves whole teams.
  app.put('/panel-management/:kind/:year/assignments',
    requireAuth, panelKindMiddleware, yearMiddleware, managerGate, async (req, res) => {
      const config = req.panelConfig;
      const year = req.panelYear;
      const parsed = config.kind === 'PROJECT' ? parseProjectMoves(req.body) : parseInternshipMoves(req.body);
      if (parsed.error) return res.status(400).json({ error: parsed.error });

      const school = req.user.school.trim();
      const client = await pool.connect();
      const transaction = panelTransaction(client);
      try {
        await transaction.begin();
        // READ COMMITTED (the default) on purpose. A REPEATABLE READ snapshot is
        // taken at the first statement, i.e. the advisory-lock SELECT, before a
        // concurrent move has finished. After waiting for the lock, the first
        // UPDATE of rows that the other move changed would fail with SQLSTATE
        // 40001. Every statement below runs after the panel lock is held, and
        // the lock serializes all writers of this batch, so each statement sees
        // the latest committed state. The batch row lock, the pre-commit
        // projectTeamSnapshotIsConsistent check and the audit row stay.
        await acquirePanelLock(client, config, school, year);
        const { rows: batchRows } = await client.query(
          `SELECT id, status${config.kind === 'PROJECT' ? ', project_team_allocation_enabled' : ''}
             FROM public.${config.batchTable}
            WHERE school = $1 AND session_year = $2
            FOR UPDATE`,
          [school, year],
        );
        if (!batchRows.length) {
          await transaction.rollback();
          return res.status(404).json({ error: 'An editable draft panel set was not found.' });
        }
        if (batchRows[0].status !== 'DRAFT') {
          await transaction.rollback();
          return res.status(409).json({ error: 'Finalized panel assignments cannot be changed.' });
        }
        const batchId = batchRows[0].id;

        if (config.kind === 'PROJECT') {
          if (batchRows[0].project_team_allocation_enabled !== true) {
            await transaction.rollback();
            return res.status(409).json({ error: 'This batch was generated without team snapshots and cannot have teams moved. Its assignments are left unchanged.' });
          }
          const { rows: projectPanelRows } = await client.query(
            `SELECT id, panel_number FROM public.project_panels WHERE batch_id = $1`,
            [batchId],
          );
          const { rows: teamRows } = await client.query(
              `SELECT panel_id, team_id, team_order
                 FROM public.project_panel_team_assignments
                WHERE batch_id = $1
                ORDER BY panel_id, team_order`,
              [batchId],
            );
          const { rows: memberRows } = await client.query(
              `SELECT panel_id, team_id, entry_number, student_name, member_order
                 FROM public.project_panel_team_assignment_members
                WHERE batch_id = $1`,
              [batchId],
            );
          const projectPlan = planProjectMoves(projectPanelRows, teamRows, memberRows, parsed.moves);
          if (projectPlan.error) {
            await transaction.rollback();
            return res.status(400).json({ error: projectPlan.error });
          }
          if (projectPlan.applied.length) {
            // Shift affected rows out of range first so no intermediate state
            // can collide with an ordering uniqueness rule.
            await client.query(
              `UPDATE public.project_panel_team_assignments
                  SET team_order = team_order + 1000000
                WHERE batch_id = $1 AND panel_id = ANY($2::bigint[])`,
              [batchId, projectPlan.affectedPanelIds],
            );
            await client.query(
              `UPDATE public.project_panel_students
                  SET student_order = student_order + 1000000
                WHERE batch_id = $1 AND panel_id = ANY($2::bigint[])`,
              [batchId, projectPlan.affectedPanelIds],
            );
            // Member rows reference (batch, panel, team) without ON UPDATE
            // CASCADE: remove those of moved teams, move the team rows, then
            // re-insert the members on the new panel.
            await client.query(
              `DELETE FROM public.project_panel_team_assignment_members
                WHERE batch_id = $1 AND team_id = ANY($2::bigint[])`,
              [batchId, projectPlan.movedTeamIds],
            );
            await client.query(
              `UPDATE public.project_panel_team_assignments target
                  SET panel_id = placement.panel_id, team_order = placement.team_order
                 FROM unnest($2::bigint[], $3::bigint[], $4::integer[])
                      AS placement(team_id, panel_id, team_order)
                WHERE target.batch_id = $1 AND target.team_id = placement.team_id`,
              [
                batchId,
                projectPlan.teamPlacements.map(item => item.teamId),
                projectPlan.teamPlacements.map(item => item.panelId),
                projectPlan.teamPlacements.map(item => item.teamOrder),
              ],
            );
            const movedSet = new Set(projectPlan.movedTeamIds);
            const newPanelByTeam = new Map(projectPlan.teamPlacements.map(item => [item.teamId, item.panelId]));
            const reinsert = memberRows.filter(row => movedSet.has(String(row.team_id)));
            await client.query(
              `INSERT INTO public.project_panel_team_assignment_members
                 (batch_id, panel_id, team_id, entry_number, student_name, member_order)
               SELECT $1, m.panel_id, m.team_id, m.entry_number, m.student_name, m.member_order
                 FROM unnest($2::bigint[], $3::bigint[], $4::varchar[], $5::varchar[], $6::integer[])
                      AS m(panel_id, team_id, entry_number, student_name, member_order)`,
              [
                batchId,
                reinsert.map(row => newPanelByTeam.get(String(row.team_id))),
                reinsert.map(row => row.team_id),
                reinsert.map(row => row.entry_number),
                reinsert.map(row => row.student_name),
                reinsert.map(row => row.member_order),
              ],
            );
            await client.query(
              `UPDATE public.project_panel_students target
                  SET panel_id = placement.panel_id, student_order = placement.student_order
                 FROM unnest($2::varchar[], $3::bigint[], $4::integer[])
                      AS placement(entry_number, panel_id, student_order)
                WHERE target.batch_id = $1 AND target.entry_number = placement.entry_number`,
              [
                batchId,
                projectPlan.studentPlacements.map(item => item.entryNumber),
                projectPlan.studentPlacements.map(item => item.panelId),
                projectPlan.studentPlacements.map(item => item.studentOrder),
              ],
            );
            await client.query(
              `UPDATE public.project_panel_batches SET updated_at = NOW() WHERE id = $1`,
              [batchId],
            );
          }
          if (!await projectTeamSnapshotIsConsistent(client, batchId)) {
            await transaction.rollback();
            return res.status(409).json({ error: 'The team move could not be applied consistently and was not saved.' });
          }
          await audit(client, req, config, 'MOVE', year, {
            batchId: String(batchId),
            moves: projectPlan.applied,
          });
          const projectData = await loadBatch(client, config, school, year);
          await transaction.commit();
          return res.json({ data: projectData });
        }

        const { rows: panelRows } = await client.query(
          `SELECT id, panel_number FROM public.${config.panelTable} WHERE batch_id = $1`,
          [batchId],
        );
        const { rows: studentRows } = await client.query(
          `SELECT panel_id, entry_number, student_order
             FROM public.${config.studentTable}
            WHERE batch_id = $1
            ORDER BY panel_id, student_order`,
          [batchId],
        );
        const plan = planInternshipMoves(panelRows, studentRows, parsed.moves);
        if (plan.error) {
          await transaction.rollback();
          return res.status(400).json({ error: plan.error });
        }

        if (plan.placements.length) {
          // Shift affected rows out of range first so no intermediate state
          // can collide with an ordering uniqueness rule.
          await client.query(
            `UPDATE public.${config.studentTable}
                SET student_order = student_order + 1000000
              WHERE batch_id = $1 AND panel_id = ANY($2::bigint[])`,
            [batchId, plan.affectedPanelIds],
          );
          await client.query(
            `UPDATE public.${config.studentTable} target
                SET panel_id = placement.panel_id, student_order = placement.student_order
               FROM unnest($2::varchar[], $3::bigint[], $4::integer[])
                    AS placement(entry_number, panel_id, student_order)
              WHERE target.batch_id = $1 AND target.entry_number = placement.entry_number`,
            [
              batchId,
              plan.placements.map(item => item.entryNumber),
              plan.placements.map(item => item.panelId),
              plan.placements.map(item => item.studentOrder),
            ],
          );
          await client.query(
            `UPDATE public.${config.batchTable} SET updated_at = NOW() WHERE id = $1`,
            [batchId],
          );
        }
        await audit(client, req, config, 'MOVE', year, {
          batchId: String(batchId),
          moves: plan.applied,
        });
        const data = await loadBatch(client, config, school, year);
        await transaction.commit();
        res.json({ data });
      } catch (error) {
        const rollbackError = await transaction.rollbackAfterFailure();
        if (rollbackError) console.error(`[PUT /panel-management/${config.kind}/${year}/assignments] rollback failed:`, rollbackError.message);
        console.error(`[PUT /panel-management/${config.kind}/${year}/assignments]`, error.message);
        if (isSchemaMissing(error) && config.kind === 'PROJECT') return sendProjectSchemaPending(res);
        if (isSchemaMissing(error)) {
          return res.status(503).json({
            error: 'Panel assignments are unavailable: schema migration pending.',
            code: 'SCHEMA_MIGRATION_PENDING',
          });
        }
        res.status(500).json({ error: 'Failed to move panel assignments.' });
      } finally {
        transaction.release();
      }
    },
  );

  app.post('/panel-management/:kind/:year/finalize',
    requireAuth, panelKindMiddleware, yearMiddleware, managerGate, async (req, res) => {
      const config = req.panelConfig;
      const year = req.panelYear;
      const school = req.user.school.trim();
      const client = await pool.connect();
      const transaction = panelTransaction(client);
      try {
        await transaction.begin();
        // READ COMMITTED (default), not REPEATABLE READ: see the faculty edit
        // route. Every statement runs after the panel lock is held, so a
        // concurrent finalize is seen as FINALIZED (409) instead of 40001 (500).
        await acquirePanelLock(client, config, school, year);
        const { rows } = await client.query(
          `SELECT id, status FROM public.${config.batchTable}
            WHERE school = $1 AND session_year = $2 FOR UPDATE`,
          [school, year],
        );
        if (!rows.length) {
          await transaction.rollback();
          return res.status(404).json({ error: 'Panel assignments must be generated before finalization.' });
        }
        if (rows[0].status === 'FINALIZED') {
          await transaction.rollback();
          return res.status(409).json({ error: 'These panel assignments are already finalized.' });
        }
        const batch = await loadBatch(client, config, school, year);
        if (config.kind === 'PROJECT' && batch.projectTeamAllocationEnabled) {
          if (!await projectTeamSnapshotIsConsistent(client, batch.id)) {
            await transaction.rollback();
            return res.status(409).json({ error: 'The saved Project team eligibility snapshot is incomplete or inconsistent. Regenerate or reconcile the draft before finalization.' });
          }
        }
        const validationError = validatePanelEdits(
          batch.panels.map(panel => ({
            panelNumber: panel.panelNumber,
            faculty: panel.faculty.map(member => ({
              professorId: member.professorId,
              isChair: member.isChair,
            })),
          })),
          batch,
        );
        if (validationError) {
          await transaction.rollback();
          return res.status(400).json({ error: validationError });
        }

        // Every student notification references student_login by foreign key, but the
        // panel student snapshot has none. Refuse before any write when a student is gone.
        // FOR KEY SHARE blocks a concurrent delete or key change until this transaction ends.
        const { rows: snapshotStudents } = await client.query(
          `SELECT entry_number FROM public.${config.studentTable} WHERE batch_id = $1`,
          [batch.id],
        );
        const snapshotEntryNumbers = [...new Set(snapshotStudents.map(row => row.entry_number))];
        const canonicalStudentKeys = [];
        if (snapshotEntryNumbers.length) {
          const normalizedSnapshot = [...new Set(snapshotEntryNumbers.map(normalizeEntryKey))];
          const { rows: registered } = await client.query(
            `SELECT entry_number FROM public.student_login
              WHERE upper(btrim(entry_number)) = ANY($1::varchar[]) FOR KEY SHARE`,
            [normalizedSnapshot],
          );
          const loginKeysByNormalized = new Map();
          for (const row of registered) {
            const key = normalizeEntryKey(row.entry_number);
            if (!loginKeysByNormalized.has(key)) loginKeysByNormalized.set(key, []);
            loginKeysByNormalized.get(key).push(row.entry_number);
          }
          const ambiguousEntryNumbers = snapshotEntryNumbers
            .filter(entryNumber => (loginKeysByNormalized.get(normalizeEntryKey(entryNumber))?.length ?? 0) > 1)
            .sort();
          if (ambiguousEntryNumbers.length) {
            await transaction.rollback();
            const named = ambiguousEntryNumbers.slice(0, 20).join(', ');
            const more = ambiguousEntryNumbers.length > 20
              ? ` and ${ambiguousEntryNumbers.length - 20} more` : '';
            return res.status(409).json({
              error: `These entry numbers match more than one student account: ${named}${more}. Fix the student records before finalizing.`,
              code: 'PANEL_STUDENT_IDENTITY_AMBIGUOUS',
              ambiguousEntryNumbers,
            });
          }
          const missingEntryNumbers = snapshotEntryNumbers
            .filter(entryNumber => !loginKeysByNormalized.has(normalizeEntryKey(entryNumber)))
            .sort();
          if (missingEntryNumbers.length) {
            await transaction.rollback();
            const named = missingEntryNumbers.slice(0, 20).join(', ');
            const more = missingEntryNumbers.length > 20
              ? ` and ${missingEntryNumbers.length - 20} more` : '';
            return res.status(409).json({
              error: `These students are no longer registered: ${named}${more}. Regenerate or fix the draft before finalizing.`,
              code: 'PANEL_STUDENTS_NOT_REGISTERED',
              missingEntryNumbers,
            });
          }
          const canonical = new Set(
            snapshotEntryNumbers.map(entryNumber => loginKeysByNormalized.get(normalizeEntryKey(entryNumber))[0]),
          );
          canonicalStudentKeys.push(...canonical);
        }

        const fileName = `${config.kind.toLowerCase()}_panel_allocations_${year}.csv`;
        const fileData = Buffer.from(createPanelCsv(batch), 'utf8');
        const { rows: fileRows } = await client.query(
          `INSERT INTO public.panel_allocation_files
             (panel_kind, batch_id, school, session_year, file_name, content_type, file_data, created_by)
           VALUES ($1, $2, $3, $4, $5, 'text/csv; charset=utf-8', $6, $7)
           RETURNING id`,
          [config.kind, batch.id, school, year, fileName, fileData, req.panelProfessorId],
        );
        const fileId = fileRows[0].id;
        await client.query(
          `UPDATE public.${config.batchTable}
              SET status = 'FINALIZED', finalized_at = NOW(),
                  finalized_by = $1, allocation_file_id = $2, updated_at = NOW()
            WHERE id = $3`,
          [req.panelProfessorId, fileId, batch.id],
        );

        const coordinatorRoles = ['HOD', 'PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR'];
        const { rows: recipientRows } = await client.query(
          `SELECT professor_id::varchar AS recipient_id
             FROM public.professor_role_assignments
            WHERE school = $1 AND is_active = TRUE
              AND role_code = ANY($2::varchar[])
           UNION
           SELECT professor_id::varchar
             FROM public.professor_login
            WHERE school = $1
           UNION
           SELECT professor_id::varchar
             FROM public.${config.memberTable}
            WHERE batch_id = $3
           UNION
           SELECT $4::varchar`,
          [school, coordinatorRoles, batch.id, req.panelProfessorId],
        );
        const professorRecipients = recipientRows.map(row => row.recipient_id);
        // Canonical student_login keys resolved (and key-locked) by the pre-check above.
        const studentRecipients = canonicalStudentKeys;
        const title = `${config.kind === 'PROJECT' ? 'Project' : 'Internship'} Panels Finalized`;
        const message = `${config.kind === 'PROJECT' ? 'Project' : 'Internship'} panel assignments have been finalized. Please download the attached panel allocation file.`;
        if (professorRecipients.length) {
          await client.query(
            `INSERT INTO public.notifications
               (recipient_professor_id, notification_type, title, message,
                related_role, sender_professor_id, attachment_id)
           SELECT recipient_id, 'PANEL_FINALIZED', $2, $3, $4, $5, $6
               FROM unnest($1::varchar[]) AS recipients(recipient_id)`,
            [professorRecipients, title, message, config.roleCode, req.panelProfessorId, fileId],
          );
        }
        if (studentRecipients.length) {
          await client.query(
            `INSERT INTO public.notifications
               (recipient_student_entry_number, notification_type, title, message,
                related_role, sender_professor_id, attachment_id)
           SELECT recipient_id, 'PANEL_FINALIZED', $2, $3, $4, $5, $6
               FROM unnest($1::varchar[]) AS recipients(recipient_id)`,
            [studentRecipients, title, message, config.roleCode, req.panelProfessorId, fileId],
          );
        }
        await audit(client, req, config, 'FINALIZE', year, {
          batchId: batch.id,
          fileId,
          notificationCount: professorRecipients.length + studentRecipients.length,
        });
        await transaction.commit();
        res.json({
          success: true,
          fileId: String(fileId),
          fileName,
          downloadUrl: `/api/panel-files/${fileId}`,
          notificationCount: professorRecipients.length + studentRecipients.length,
          studentNotificationCount: studentRecipients.length,
          facultyNotificationCount: professorRecipients.length,
        });
      } catch (error) {
        const rollbackError = await transaction.rollbackAfterFailure();
        if (rollbackError) console.error(`[POST /panel-management/${config.kind}/${year}/finalize] rollback failed:`, rollbackError.message);
        console.error(`[POST /panel-management/${config.kind}/${year}/finalize]`, describePanelError(error));
        if (isSchemaMissing(error) && config.kind === 'PROJECT') return sendProjectSchemaPending(res);
        res.status(500).json({ error: 'Failed to finalize panels and notify recipients.' });
      } finally {
        transaction.release();
      }
    },
  );

  app.get('/panel-allocations/:kind/:year',
    requireAuth, panelKindMiddleware, yearMiddleware,
    (req, res, next) => {
      if (req.user?.role === 'student') {
        if (!validIdentityPart(req.user.entryNumber) || !validIdentityPart(req.user.school))
          return res.status(403).json({ error: 'A valid student identity is required.' });
        return next();
      }
      return managerAuthorization(req, res, next, pool, req.panelConfig);
    }, async (req, res) => {
      if (!['student', 'professor'].includes(req.user.role))
        return res.status(403).json({ error: 'This account cannot view panel allocations.' });
      try {
        const batch = await loadBatch(pool, req.panelConfig, req.user.school.trim(), req.panelYear);
        if (!batch || batch.status !== 'FINALIZED')
          return res.status(404).json({ error: 'No finalized panel allocations were found for this year.' });
        if (req.user.role === 'student') {
          const assigned = batch.panels.filter(panel =>
            panel.students.some(student =>
              normalizeEntryKey(student.entryNumber) === normalizeEntryKey(req.user.entryNumber)),
          );
          if (!assigned.length) return res.status(404).json({ error: 'No panel assignment was found for this student.' });
          batch.panels = assigned;
        }
        res.json({ data: batch });
      } catch (error) {
        console.error(`[GET /panel-allocations/${req.panelConfig.kind}/${req.params.year}]`, error.message);
        if (isSchemaMissing(error)) return sendProjectSchemaPending(res, 'Panel allocations');
        res.status(500).json({ error: 'Failed to load finalized panel allocations.' });
      }
    },
  );

  app.get('/panel-files/:id', requireAuth, async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid allocation file ID.' });
    const isStudent = req.user?.role === 'student' && validIdentityPart(req.user.entryNumber);
    const professorId = validIdentityPart(req.user?.professorId) ? req.user.professorId.trim() : '';
    const school = validIdentityPart(req.user?.school) ? req.user.school.trim() : '';
    const roles = Array.isArray(req.user?.roles) ? req.user.roles : [];
    const permissions = Array.isArray(req.user?.permissions) ? req.user.permissions : [];
    const coordinatorScopes = [
      { kind: 'PROJECT', role: 'PROJECT_COORDINATOR', permission: 'MANAGE_PROJECT_TEAMS' },
      { kind: 'INTERNSHIP', role: 'INTERNSHIP_COORDINATOR', permission: 'MANAGE_INTERNSHIP_PANELS' },
    ].filter(scope => !roles.includes('HOD') && roles.includes(scope.role) && permissions.includes(scope.permission));
    // A professor with no HOD or coordinator role is a plain faculty recipient. Such a
    // professor may open only a file that a PANEL_FINALIZED notification sent to them
    // points at (the same rule students follow). Coordinator and HOD rules are unchanged.
    const isFacultyRecipient = !isStudent && req.user?.role === 'professor' && Boolean(professorId) && Boolean(school)
      && !coordinatorScopes.length
      && !roles.some(role => ['HOD', 'PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR'].includes(role));
    if (!isStudent && !isFacultyRecipient && (req.user?.role !== 'professor' || !professorId || !school || !coordinatorScopes.length))
      return res.status(403).json({ error: 'This account cannot download panel files.' });
    try {
      const { rows: fileMetadata } = await pool.query(
        `SELECT file.id, file.panel_kind, file.batch_id, file.school, file.session_year
           FROM public.panel_allocation_files file
          WHERE file.id = $1`,
        [req.params.id],
      );
      if (!fileMetadata.length) return res.status(404).json({ error: 'Panel allocation file not found.' });
      const file = fileMetadata[0];
      const scope = coordinatorScopes.find(item => item.kind === file.panel_kind);
      const config = file.panel_kind === 'PROJECT' ? PANEL_CONFIG.project
        : file.panel_kind === 'INTERNSHIP' ? PANEL_CONFIG.internship : null;
      if (!config) return res.status(404).json({ error: 'Panel allocation file not found.' });
      if (!isStudent && !isFacultyRecipient && !scope) return res.status(404).json({ error: 'Panel allocation file not found.' });
      if (isFacultyRecipient) {
        const { rows: facultyRows } = await pool.query(
          `SELECT 1
             FROM public.notifications notification
             JOIN public.${config.batchTable} batch
               ON batch.id = $2 AND batch.allocation_file_id = notification.attachment_id
            WHERE notification.attachment_id = $1
              AND notification.notification_type = 'PANEL_FINALIZED'
              AND notification.recipient_professor_id = $3
              AND batch.school = $4 AND batch.status = 'FINALIZED'`,
          [file.id, file.batch_id, professorId, school],
        );
        if (!facultyRows.length) return res.status(404).json({ error: 'Panel allocation file not found.' });
      } else if (!isStudent) {
        const { rows: assignmentRows } = await pool.query(
          `SELECT 1
             FROM public.professor_role_assignments assignment
             JOIN public.${config.batchTable} batch
               ON batch.id = $5 AND batch.allocation_file_id = $6
            WHERE assignment.professor_id = $1 AND assignment.school = $2
              AND assignment.role_code = $3 AND assignment.is_active = TRUE
              AND (assignment.session_year::varchar = $4 OR assignment.session_year IS NULL)
              AND batch.school = $2 AND batch.session_year = $4
              AND batch.status = 'FINALIZED'`,
          [professorId, school, scope.role, file.session_year, file.batch_id, file.id],
        );
        if (!assignmentRows.length) return res.status(404).json({ error: 'Panel allocation file not found.' });
      } else {
        const { rows: recipientRows } = await pool.query(
          `SELECT 1
             FROM public.notifications notification
             JOIN public.${config.batchTable} batch
               ON batch.id = $2 AND batch.allocation_file_id = notification.attachment_id
             JOIN public.${config.panelTable} panel ON panel.batch_id = batch.id
             JOIN public.${config.studentTable} student
               ON student.batch_id = batch.id AND student.panel_id = panel.id
            WHERE notification.attachment_id = $1
              AND notification.recipient_student_entry_number = $3
              AND upper(btrim(student.entry_number)) = upper(btrim($3))
              AND batch.status = 'FINALIZED'`,
          [file.id, file.batch_id, req.user.entryNumber],
        );
        if (!recipientRows.length) return res.status(404).json({ error: 'Panel allocation file not found.' });
      }
      const { rows } = await pool.query(
        `SELECT file.file_name, file.content_type, file.file_data
           FROM public.panel_allocation_files file
           JOIN public.${config.batchTable} batch
             ON batch.id = file.batch_id AND batch.allocation_file_id = file.id
          WHERE file.id = $1 AND batch.id = $2 AND batch.status = 'FINALIZED'
            AND file.school = batch.school AND file.session_year = batch.session_year`,
        [file.id, file.batch_id],
      );
      if (!rows.length) return res.status(404).json({ error: 'Panel allocation file not found.' });
      const safeName = rows[0].file_name.replace(/[\r\n"]/g, '_');
      res.setHeader('Content-Type', rows[0].content_type);
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(rows[0].file_data);
    } catch (error) {
      console.error('[GET /panel-files/:id]', error.message);
      res.status(500).json({ error: 'Failed to download the allocation file.' });
    }
  });

  const requireStudentNotificationIdentity = action => (req, res, next) => {
    const entryNumber = typeof req.user?.entryNumber === 'string' ? req.user.entryNumber.trim() : '';
    if (req.user?.role !== 'student' || !entryNumber)
      return res.status(403).json({ error: `Only students can ${action} these notifications.` });
    req.user.entryNumber = entryNumber;
    return next();
  };

  app.get('/student/notifications', requireAuth, requireStudentNotificationIdentity('view'), async (req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT notification.notification_id AS id,
                notification.notification_type, notification.title,
                notification.message, notification.related_role,
                notification.is_read, notification.created_at,
                file.id AS attachment_id, file.file_name AS attachment_file_name,
                file.panel_kind, file.session_year AS panel_year
           FROM public.notifications notification
           LEFT JOIN public.panel_allocation_files file
             ON file.id = notification.attachment_id
           WHERE notification.recipient_student_entry_number = $1
          ORDER BY notification.created_at DESC
          LIMIT 100`,
        [req.user.entryNumber],
      );
      res.json({ data: rows });
    } catch (error) {
      console.error('[GET /student/notifications]', error.message);
      res.status(500).json({ error: 'Failed to load student notifications.' });
    }
  });

  app.patch('/student/notifications/:id/read', requireAuth, requireStudentNotificationIdentity('update'), async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid notification ID.' });
    try {
      const { rowCount } = await pool.query(
        `UPDATE public.notifications
            SET is_read = TRUE
          WHERE notification_id = $1 AND recipient_student_entry_number = $2`,
        [req.params.id, req.user.entryNumber],
      );
      if (!rowCount) return res.status(404).json({ error: 'Notification not found.' });
      res.json({ success: true });
    } catch (error) {
      console.error('[PATCH /student/notifications/:id/read]', error.message);
      res.status(500).json({ error: 'Failed to mark notification as read.' });
    }
  });
}

export function registerPanelManagementRoutes(app, { pool, requireAuth }) {
  addRoutes(app, pool, requireAuth);
}

/**
 * Form-I recovery routes: show the Project panel batch that blocks a new Form-I and let the
 * authorized Project Coordinator discard a DRAFT batch. FINALIZED batches are never discarded.
 * Deleting the batch row cascades to panels, members, students and team assignments.
 * panel_allocation_files rows are never touched.
 */
export function registerProjectPanelBatchRoutes(app, { pool, requireAuth, requirePermission, requireCoordinatorWindowAssignment }) {
  const coordinatorGate = getYear => [
    requireAuth,
    requirePermission('MANAGE_PROJECT_FORMS'),
    requireCoordinatorWindowAssignment('PROJECT_COORDINATOR', 'MANAGE_PROJECT_FORMS', getYear),
  ];

  app.get('/project-panel/batch-status', ...coordinatorGate(req => req.query?.sessionYear), async (req, res) => {
    const { school, year } = req.coordinatorWindow;
    try {
      const summary = await getProjectPanelBatchSummary(pool, school, year);
      if (!summary) return res.json({ exists: false, canDiscard: false });
      return res.json({ exists: true, ...summary, canDiscard: summary.status === 'DRAFT' });
    } catch (error) {
      console.error('[GET /project-panel/batch-status]', error.message);
      return res.status(500).json({ error: 'Failed to load the Project panel batch status.' });
    }
  });

  app.delete('/project-panel/batches/:id', ...coordinatorGate(req => req.body?.sessionYear), async (req, res) => {
    if (!/^\d{1,18}$/.test(req.params.id)) return res.status(400).json({ error: 'A valid batch ID is required.' });
    if (req.body?.confirm !== true) return res.status(400).json({ error: 'Discarding a batch requires confirm: true.' });
    const { school, year, professorId } = req.coordinatorWindow;
    const client = await pool.connect();
    let open = false;
    let discard;
    try {
      await client.query('BEGIN');
      open = true;
      await acquireProjectForm1EligibilityLock(client, school, year);
      const { rows: [batch] } = await client.query(
        `SELECT id, status FROM public.project_panel_batches
          WHERE id = $1 AND school = $2 AND session_year = $3
          FOR UPDATE`,
        [req.params.id, school, String(year)],
      );
      if (!batch) {
        await client.query('ROLLBACK'); open = false;
        return res.status(404).json({ error: 'Project panel batch not found for this school and year.' });
      }
      if (batch.status !== 'DRAFT') {
        await client.query('ROLLBACK'); open = false;
        return res.status(409).json({ error: 'Only a DRAFT Project panel batch can be discarded.' });
      }
      const summary = await getProjectPanelBatchSummary(client, school, year);
      const counts = summary && summary.id === String(batch.id) ? summary : { panelCount: null, memberCount: null, studentCount: null };
      const { rowCount } = await client.query(
        `DELETE FROM public.project_panel_batches
          WHERE id = $1 AND status = 'DRAFT' AND school = $2 AND session_year = $3`,
        [batch.id, school, String(year)],
      );
      if (rowCount !== 1) throw new Error('Unexpected number of batches deleted.');
      await client.query('COMMIT'); open = false;
      console.log(`[PROJECT_PANEL_DISCARD] batch=${batch.id} coordinator=${professorId} panels=${counts.panelCount} members=${counts.memberCount} students=${counts.studentCount}`);
      return res.json({ success: true, deleted: { batchId: String(batch.id), ...counts } });
    } catch (error) {
      if (open) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { discard = rollbackError; }
      }
      console.error('[DELETE /project-panel/batches/:id]', error.message);
      return res.status(500).json({ error: 'Failed to discard the Project panel batch.' });
    } finally {
      client.release(discard);
    }
  });
}
