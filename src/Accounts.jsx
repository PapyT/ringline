// Sign up, sign in and the account's own profile card.
// Kept in its own file so App.jsx stays small.
import { useState } from "react";

async function api(path, body, method) {
  const headers = {};
  try {
    const sid = localStorage.getItem("ringline.sid");
    if (sid) headers["x-ringline-session"] = sid;
  } catch {
    /* storage is off */
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

export function AuthCard({ initialMode, onAuthed, onGuest }) {
  const [mode, setMode] = useState(initialMode === "signin" ? "signin" : "signup");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function pick(next) {
    setMode(next);
    setError("");
    setPassword("");
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const body = mode === "signup" ? { name, email, password } : { email, password };
      const data = await api(mode === "signup" ? "/api/auth/signup" : "/api/auth/login", body);
      onAuthed(data.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card auth-card">
      <div className="kicker">Step 1 · Your account</div>
      <h2>{mode === "signup" ? "Create your Ringline account" : "Sign in to Ringline"}</h2>
      <p className="lead">
        An account keeps your details, your business profile, your phone number, your calendar and
        your API keys together. Sign in on any device to pick up where you stopped.
      </p>
      <div className="tabs" role="tablist" aria-label="Account">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signup"}
          className={`chip ${mode === "signup" ? "on" : ""}`}
          onClick={() => pick("signup")}
        >
          Sign up
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signin"}
          className={`chip ${mode === "signin" ? "on" : ""}`}
          onClick={() => pick("signin")}
        >
          Sign in
        </button>
      </div>
      {error && (
        <div className="alert auth-alert" role="alert">
          {error}
        </div>
      )}
      <form className="biz-form" onSubmit={submit}>
        {mode === "signup" && (
          <label className="field">
            <span>Your name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Elisha Enaruvbe"
              autoComplete="name"
              maxLength={80}
              required
            />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@yourbusiness.com"
            autoComplete="email"
            maxLength={120}
            required
          />
        </label>
        <label className="field">
          <span>
            Password {mode === "signup" && <em>(at least 8 characters)</em>}
          </span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            minLength={mode === "signup" ? 8 : undefined}
            maxLength={200}
            required
          />
        </label>
        <div className="form-actions">
          <button className="btn primary" type="submit" disabled={busy}>
            {busy
              ? mode === "signup"
                ? "Creating your account…"
                : "Signing in…"
              : mode === "signup"
                ? "Create account"
                : "Sign in"}
          </button>
        </div>
      </form>
      <p className="hint">
        Demo account: data is kept in memory and resets when the server restarts. Passwords are
        stored only as salted hashes.
      </p>
      <p className="hint">
        Just want to look around?{" "}
        <button type="button" className="link-btn" onClick={onGuest}>
          Try the demo without an account
        </button>
      </p>
    </section>
  );
}

export function ProfileCard({ account, onSaved, onClose }) {
  const [form, setForm] = useState({
    name: account.name || "",
    phone: account.phone || "",
    company: account.company || "",
    role: account.role || "",
    city: account.city || "",
  });
  const [pw, setPw] = useState({ current: "", next: "" });
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  async function save(e) {
    e.preventDefault();
    setBusy("profile");
    setError("");
    setNote("");
    try {
      const data = await api("/api/account/profile", form, "PATCH");
      onSaved(data.state);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function changePassword(e) {
    e.preventDefault();
    setBusy("password");
    setError("");
    setNote("");
    try {
      await api("/api/account/password", pw);
      setPw({ current: "", next: "" });
      setNote("Password changed.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <div className="kicker">Your profile</div>
          <h2>
            {account.profileDone ? `Profile for ${account.name}` : `Welcome, ${account.name}. Set up your profile.`}
          </h2>
        </div>
        {account.profileDone && (
          <button className="btn ghost small" type="button" onClick={onClose}>
            Close
          </button>
        )}
      </div>
      <p className="lead">
        Signed in as {account.email}. Tell us who you are and which business this account is for.
      </p>
      {error && (
        <div className="alert auth-alert" role="alert">
          {error}
        </div>
      )}
      <form className="biz-form" onSubmit={save}>
        <div className="grid2">
          <label className="field">
            <span>Full name</span>
            <input
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              autoComplete="name"
              maxLength={80}
              required
            />
          </label>
          <label className="field">
            <span>Business name</span>
            <input
              value={form.company}
              onChange={(e) => setForm((f) => ({ ...f, company: e.target.value }))}
              placeholder="Bloom Studio"
              autoComplete="organization"
              maxLength={80}
            />
          </label>
          <label className="field">
            <span>Your role</span>
            <input
              value={form.role}
              onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}
              placeholder="Owner, manager, front desk…"
              maxLength={80}
            />
          </label>
          <label className="field">
            <span>Phone</span>
            <input
              value={form.phone}
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
              placeholder="732-555-0100 (optional)"
              inputMode="tel"
              maxLength={30}
            />
          </label>
          <label className="field">
            <span>City</span>
            <input
              value={form.city}
              onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
              placeholder="New Brunswick, NJ"
              autoComplete="address-level2"
              maxLength={80}
            />
          </label>
        </div>
        <div className="form-actions">
          <button className="btn primary" type="submit" disabled={!!busy}>
            {busy === "profile" ? "Saving…" : "Save profile"}
          </button>
          {!account.profileDone && (
            <span className="hint">Your profile is your own. You can change it at any time.</span>
          )}
        </div>
      </form>
      <details className="prompt-box">
        <summary>Change password</summary>
        <form className="biz-form" onSubmit={changePassword}>
          <div className="grid2">
            <label className="field">
              <span>Current password</span>
              <input
                type="password"
                value={pw.current}
                onChange={(e) => setPw((f) => ({ ...f, current: e.target.value }))}
                autoComplete="current-password"
                maxLength={200}
                required
              />
            </label>
            <label className="field">
              <span>New password (at least 8 characters)</span>
              <input
                type="password"
                value={pw.next}
                onChange={(e) => setPw((f) => ({ ...f, next: e.target.value }))}
                autoComplete="new-password"
                minLength={8}
                maxLength={200}
                required
              />
            </label>
          </div>
          <div className="form-actions">
            <button className="btn ghost small" type="submit" disabled={!!busy}>
              {busy === "password" ? "Saving…" : "Change password"}
            </button>
            {note && <span className="ok">{note}</span>}
          </div>
        </form>
      </details>
    </section>
  );
}
