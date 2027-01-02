/** A check said no. `status`, `reason` and optional structured `detail` go back to the caller. */
class Refused extends Error {
  constructor(status, reason, detail = null) {
    super(reason);
    this.status = status;
    this.reason = reason;
    if (detail) this.detail = detail;
  }
}

/** A job failed with a code that is safe to show. */
const failure = (code) => Object.assign(new Error(code), { code });

module.exports = { Refused, failure };
