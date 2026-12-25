/** A check said no. `status` and `reason` go back to the caller as they are. */
class Refused extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

/** A job failed with a code that is safe to show. */
const failure = (code) => Object.assign(new Error(code), { code });

module.exports = { Refused, failure };
