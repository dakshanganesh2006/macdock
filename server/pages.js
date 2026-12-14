'use strict';

const fs = require('node:fs');
const path = require('node:path');

function createTemplates(publicDir) {
  const appTemplate = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const loginTemplate = fs.readFileSync(path.join(publicDir, 'login.html'), 'utf8');

  return {
    renderApp({ nonce, boot, base }) {
      const bootJson = JSON.stringify(boot)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
      return appTemplate
        .replaceAll('__BASE__', base)
        .replaceAll('__NONCE__', nonce)
        .replace('__BOOT__', bootJson);
    },

    renderLogin({ nonce, error = '' }) {
      const errorHtml = error
        ? `<div class="notice error" role="alert">${escapeHtml(error)}</div>`
        : '';
      return loginTemplate.replaceAll('__NONCE__', nonce).replace('__ERROR__', errorHtml);
    },
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function appCsp(nonce) {
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "font-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function loginCsp(nonce) {
  return [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    "img-src data:",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

module.exports = { createTemplates, escapeHtml, appCsp, loginCsp };
