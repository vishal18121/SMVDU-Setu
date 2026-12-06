// One-off helper: generates bcrypt hashes for plain-text passwords.
// Usage: pipe one plaintext password per line into this script.
// Copy the output hashes into your SQL UPDATE statements.

import bcrypt from 'bcryptjs';

let input = '';
for await (const chunk of process.stdin) input += chunk;
const passwords = input.split(/\r?\n/).filter(Boolean);

if (passwords.length === 0) {
  throw new Error('Provide one password per input line; plaintext passwords are not stored in this script.');
}

for (const password of passwords) {
  const hash = await bcrypt.hash(password, 10);
  console.log(`\nHash  : ${hash}`);
  console.log(`SQL   : UPDATE public.professor_login SET password = '${hash}' WHERE professor_mail = 'their@email.com';`);
}
