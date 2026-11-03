'use strict';

const { z } = require('zod');

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/, 'Invalid slug');
const grade = z.string().regex(/^[A-Za-z]{1,3}$/);

module.exports = { slug, grade };
