'use strict';

/**
 * An error that is safe to show to the client. `hint` is optional extra
 * guidance (for example, how to grant an Automation permission).
 */
class MacDockError extends Error {
  constructor(code, message, status = 500, hint = '') {
    super(message);
    this.name = 'MacDockError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

module.exports = { MacDockError };
