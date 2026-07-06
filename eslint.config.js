'use strict';

const surgioConfig = require('@surgio/eslint-config-surgio');

module.exports = [
  {
    ignores: ['dist/**', 'node_modules/**'],
  },
  ...surgioConfig,
];
