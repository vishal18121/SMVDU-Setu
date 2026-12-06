export const internshipMarksheetHeaders = ['S.No', 'Entry Number', 'Name', 'title_of_work', 'Marks'];
export const internshipAttendanceHeaders = ['S.No', 'Entry Number', 'Name', 'title_of_work', 'Sign'];
export const projectMarksheetHeaders = ['S.no', 'team_id', 'project_title', 'description', 'team_name', 'Members', 'Marks'];
export const projectAttendanceHeaders = ['S.no', 'team_id', 'project_title', 'description', 'team_name', 'Members', 'Sign'];

export function csvCell(value) {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(headers, rows) {
  return [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function projectMemberCell(members) {
  const parsed = typeof members === 'string' ? JSON.parse(members) : members;
  if (!Array.isArray(parsed)) return '';
  return parsed.map(member => {
    const name = typeof member?.member_name === 'string' ? member.member_name : '';
    const entryNumber = typeof member?.entry_number === 'string' ? member.entry_number : '';
    return `${name} (${entryNumber})`;
  }).join('; ');
}
