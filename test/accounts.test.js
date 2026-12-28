import test from "node:test";
import assert from "node:assert/strict";
import {
  accountFromToken,
  changePassword,
  cleanEmail,
  endSession,
  issueToken,
  login,
  newAccountStore,
  publicAccount,
  signup,
  updateProfile,
} from "../accounts.js";

const NOW = new Date(2026, 11, 28, 10, 0, 0);

function makeStore() {
  return newAccountStore();
}

test("signup: a valid sign up makes an account, hashes the password and hides it", () => {
  const store = makeStore();
  const out = signup(store, { name: "  Elisha Enaruvbe ", email: " Elisha@Example.com ", password: "correct horse" }, NOW);
  assert.equal(out.error, undefined);
  assert.equal(out.account.id, "acct-1");
  assert.equal(out.account.name, "Elisha Enaruvbe");
  assert.equal(out.account.email, "elisha@example.com");
  assert.match(out.token, /^[0-9a-f]{64}$/);
  assert.notEqual(out.account.passwordHash, "correct horse");
  assert.match(out.account.passwordHash, /^[0-9a-f]{64}$/);
  assert.notEqual(out.account.salt, "");

  const pub = publicAccount(out.account);
  const text = JSON.stringify(pub);
  assert.equal(text.includes("correct horse"), false);
  assert.equal(text.includes(out.account.passwordHash), false);
  assert.equal(text.includes(out.account.salt), false);
  assert.equal(pub.profileDone, false);
  assert.equal(store.byEmail.get("elisha@example.com"), out.account);
  assert.equal(store.byId.get("acct-1"), out.account);
});

test("signup: bad input is refused, and one email makes one account", () => {
  const store = makeStore();
  assert.equal(signup(store, { name: "", email: "a@b.co", password: "12345678" }, NOW).status, 400);
  assert.equal(signup(store, { name: "Sam", email: "not-an-email", password: "12345678" }, NOW).status, 400);
  assert.equal(signup(store, { name: "Sam", email: "sam@example.com", password: "short" }, NOW).status, 400);

  const ok = signup(store, { name: "Sam", email: "sam@example.com", password: "12345678" }, NOW);
  assert.equal(ok.error, undefined);
  const again = signup(store, { name: "Sam Two", email: "SAM@example.com", password: "12345678" }, NOW);
  assert.equal(again.status, 409);
  assert.match(again.error, /already exists/);
  assert.equal(store.byId.size, 1);
  assert.equal(cleanEmail("  A@B.CO "), "a@b.co");
});

test("login: the right password signs in, the wrong one does not, and the message is the same", () => {
  const store = makeStore();
  signup(store, { name: "Sam", email: "sam@example.com", password: "12345678" }, NOW);

  const wrong = login(store, { email: "sam@example.com", password: "87654321" }, NOW);
  assert.equal(wrong.status, 401);
  assert.equal(wrong.error, "The email or password is not correct.");

  const nobody = login(store, { email: "no@example.com", password: "12345678" }, NOW);
  assert.equal(nobody.status, 401);
  assert.equal(nobody.error, wrong.error);

  const ok = login(store, { email: "SAM@example.com", password: "12345678" }, NOW);
  assert.equal(ok.error, undefined);
  assert.equal(ok.account.email, "sam@example.com");
  assert.match(ok.token, /^[0-9a-f]{64}$/);
  assert.notEqual(ok.token, wrong.token);
});

test("sign-in tokens find the account, expire after 7 days, and stop working after sign out", () => {
  const store = makeStore();
  const { account, token } = signup(store, { name: "Sam", email: "sam@example.com", password: "12345678" }, NOW);

  assert.equal(accountFromToken(store, token, NOW), account);
  assert.equal(accountFromToken(store, "deadbeef", NOW), null);
  assert.equal(accountFromToken(store, "", NOW), null);

  const day6 = new Date(NOW.getTime() + 6 * 86400000);
  assert.equal(accountFromToken(store, token, day6), account);
  const day8 = new Date(NOW.getTime() + 8 * 86400000);
  assert.equal(accountFromToken(store, token, day8), null);
  assert.equal(store.tokens.has(token), false);

  const fresh = issueToken(store, account, NOW);
  endSession(store, fresh);
  assert.equal(accountFromToken(store, fresh, NOW), null);
});

test("profile: save the account's own details, and a bad phone is refused", () => {
  const store = makeStore();
  const { account } = signup(store, { name: "Sam", email: "sam@example.com", password: "12345678" }, NOW);
  assert.equal(account.profileDone, false);

  const bad = updateProfile(account, { phone: "call me" }, NOW);
  assert.equal(bad.status, 400);
  assert.equal(account.profileDone, false);

  const emptyName = updateProfile(account, { name: "   " }, NOW);
  assert.equal(emptyName.status, 400);

  const ok = updateProfile(
    account,
    { name: " Sam Lee ", phone: "732-555-0101", company: "Bloom Studio", role: "Owner", city: "New Brunswick" },
    NOW
  );
  assert.equal(ok.error, undefined);
  assert.equal(account.name, "Sam Lee");
  assert.equal(account.company, "Bloom Studio");
  assert.equal(account.role, "Owner");
  assert.equal(account.city, "New Brunswick");
  assert.equal(account.profileDone, true);
  assert.equal(account.updatedAt, NOW.toISOString());

  // A later save without the phone keeps the phone.
  updateProfile(account, { role: "Manager" }, NOW);
  assert.equal(account.phone, "732-555-0101");
  assert.equal(account.role, "Manager");
});

test("change password: the current password is needed, and the new one replaces it", () => {
  const store = makeStore();
  const { account } = signup(store, { name: "Sam", email: "sam@example.com", password: "12345678" }, NOW);
  const oldHash = account.passwordHash;

  const wrong = changePassword(account, { current: "nope-nope", next: "newpass99" }, NOW);
  assert.equal(wrong.status, 401);
  assert.equal(account.passwordHash, oldHash);

  const short = changePassword(account, { current: "12345678", next: "abc" }, NOW);
  assert.equal(short.status, 400);

  const ok = changePassword(account, { current: "12345678", next: "newpass99" }, NOW);
  assert.equal(ok.error, undefined);
  assert.notEqual(account.passwordHash, oldHash);

  assert.equal(login(store, { email: "sam@example.com", password: "12345678" }, NOW).status, 401);
  assert.equal(login(store, { email: "sam@example.com", password: "newpass99" }, NOW).error, undefined);
});
