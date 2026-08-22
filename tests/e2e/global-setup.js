// Creates one throwaway Supabase account before the @critical suite runs,
// signs in via the real login form (not injected storage state) so the
// test also exercises the actual sign-in flow, not just the chat itself.
//
// Service key resolution: prefers SUPABASE_SERVICE_ROLE_KEY from the
// environment (what CI provides via GitHub Actions secrets — see
// .github/workflows/ci.yml) — falls back to reading the backend repo's
// local .env only when that env var isn't set, for local dev convenience
// on this machine. The old version hardcoded the local .env path with no
// fallback at all, which would have failed outright in CI (different OS,
// different repo, that path doesn't exist there).
const fs = require('fs');
const path = require('path');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://rwursqisimkcwdwvcbdw.supabase.co';
const CREDS_FILE = path.join(__dirname, '.testuser.json');

function resolveServiceKey() {
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return process.env.SUPABASE_SERVICE_ROLE_KEY;
  }
  const envPath = 'D:/SevoBackend/.env';
  if (!fs.existsSync(envPath)) {
    throw new Error('No SUPABASE_SERVICE_ROLE_KEY in the environment, and D:/SevoBackend/.env does not exist here (expected in CI) — needed to create a throwaway test account.');
  }
  const content = fs.readFileSync(envPath, 'utf8');
  const match = content.match(/^SUPABASE_KEY=(.+)$/m);
  if (!match) throw new Error('SUPABASE_KEY not found in D:/SevoBackend/.env — needed to create a throwaway test account.');
  return match[1].trim();
}

module.exports = async () => {
  const serviceKey = resolveServiceKey();
  const email = `pw-${Date.now()}@example.com`;
  const password = 'PlaywrightThrowaway!1';

  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      'apikey': serviceKey,
      'Authorization': `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!res.ok) {
    throw new Error(`Failed to create throwaway test account: ${res.status} ${await res.text()}`);
  }
  const user = await res.json();

  // Seed one memory directly (no embedding needed for the inspector —
  // it's a plain read, doesn't touch retrieval/pgvector) so the
  // inspector test has real data to render, same seeding pattern as
  // account creation above.
  const memoryContent = 'Playwright seeded memory for inspector test';
  const memoryRes = await fetch(`${SUPABASE_URL}/rest/v1/user_memories`, {
    method: 'POST',
    headers: {
      'apikey': serviceKey,
      'Authorization': `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation',
    },
    body: JSON.stringify({
      user_id: user.id,
      memory_type: 'semantic',
      content: memoryContent,
      confidence: 'confirmed',
    }),
  });
  if (!memoryRes.ok) {
    throw new Error(`Failed to seed test memory: ${memoryRes.status} ${await memoryRes.text()}`);
  }

  fs.writeFileSync(CREDS_FILE, JSON.stringify({ email, password, userId: user.id, memoryContent }, null, 2));
  console.log(`[global-setup] Created throwaway test account: ${email}`);
};
