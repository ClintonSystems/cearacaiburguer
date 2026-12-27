import "server-only";

import {
  createHash,
  timingSafeEqual,
} from "node:crypto";

export function verifyFinancePassword(password: string) {
  const expected = process.env.FINANCE_ADMIN_PASSWORD;

  if (
    !expected ||
    expected.length < 15 ||
    expected === process.env.ADMIN_PASSWORD
  ) {
    return false;
  }

  if (
    typeof password !== "string" ||
    password.length === 0 ||
    password.length > 256
  ) {
    return false;
  }

  const suppliedHash = createHash("sha256")
    .update(password)
    .digest();

  const expectedHash = createHash("sha256")
    .update(expected)
    .digest();

  return timingSafeEqual(
    suppliedHash,
    expectedHash,
  );
}
