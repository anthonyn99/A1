// Wraps a worker module's default export so every request a suite sends
// carries a valid Guardian pass (docs/Guardian/README.md, "The pass") and the
// env holds its key. For suites that test what happens AFTER the pass check.
//   const worker = withPass((await import('../workers/personal-ai/worker.js')).default);
import crypto from 'node:crypto';
export const TEST_PASS_SECRET = 'test-pass-secret';
export function testPass(owner = 'tony') {
  const body = Buffer.from(JSON.stringify({ o: owner, v: 't', iat: 1, exp: 4e9 })).toString('base64url');
  return 'a1p.' + body + '.' + crypto.createHmac('sha256', TEST_PASS_SECRET).update('a1p.' + body).digest('base64url');
}
export function withPass(worker) {
  return {
    ...worker,
    fetch(req, env, ctx) {
      const h = new Headers(req.headers);
      if (!h.has('X-A1-Pass')) h.set('X-A1-Pass', testPass());
      return worker.fetch(new Request(req, { headers: h }), { PASS_SECRET: TEST_PASS_SECRET, ...(env || {}) }, ctx);
    },
  };
}
