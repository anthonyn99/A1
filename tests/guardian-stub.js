// A stand-in Guardian.pass for suites that run page code in a vm sandbox.
// The page calls Guardian.pass.fetch for personal-ai (docs/Guardian/README.md,
// "The pass"); here that is the sandbox's own fake fetch, read at call time so
// a suite can swap it. Signed in already, no pass prompt.
//   ctx.Guardian = require('./guardian-stub')(ctx);
'use strict';
module.exports = function guardianStub(ctx) {
  const user = { uid: 'a1-tony', isAnonymous: false };
  return {
    pass: {
      fetch: (url, init) => (ctx.fetch || (ctx.window && ctx.window.fetch))(url, init),
      signIn: async () => user,
      ensure: async () => 'a1p.test.pass',
      get: () => 'a1p.test.pass',
      owner: () => 'tony',
      headers: () => ({ 'X-A1-Pass': 'a1p.test.pass' }),
      drop() {},
    },
  };
};
