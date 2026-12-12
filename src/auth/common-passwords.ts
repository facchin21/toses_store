// Lista corta de contraseñas comunes de >= 12 caracteres (fuente: listas públicas
// de contraseñas filtradas). No pretende ser exhaustiva: frena lo más obvio.
const COMMON = new Set([
  "123456789012",
  "1234567890123",
  "12345678901234",
  "123456789abc",
  "1q2w3e4r5t6y",
  "qwertyuiop12",
  "qwertyuiopasdf",
  "qwerty123456",
  "password1234",
  "password12345",
  "password123456",
  "passw0rd1234",
  "contraseña123",
  "contrasena123",
  "contraseña1234",
  "administrator",
  "admin1234567",
  "adminadmin123",
  "iloveyou1234",
  "aaaaaaaaaaaa",
  "abcdefghijkl",
  "abc123456789",
  "letmein12345",
  "welcome12345",
  "changeme1234",
  "superman1234",
  "football1234",
  "bocajuniors12",
  "riverplate12",
  "argentina123",
  "argentina1234",
]);

export function isCommonPassword(pw: string): boolean {
  const p = pw.toLowerCase();
  return COMMON.has(p) || /^(.)\1+$/.test(p);
}
