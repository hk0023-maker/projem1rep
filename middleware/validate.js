const { z } = require('zod');

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(6).max(128);
const nickname = z.string().trim().min(2).max(32)
  .regex(/^[a-zA-Z0-9_.-]+$/, 'invalid_nickname');
const locale = z.enum(['tr','en','de','it','pt','fr','es']);
const uuid = z.string().uuid();

const schemas = {
  register: z.object({
    email,
    password,
    nickname: nickname.optional(),
    locale: locale.optional(),
  }),
  login: z.object({
    email,
    password: z.string().min(1).max(128),
    remember: z.boolean().optional(),
  }),
  updateProfile: z.object({
    nickname: nickname.optional(),
    locale: locale.optional(),
    current_password: z.string().max(128).optional(),
    new_password: password.optional(),
  }),
  friendRequest: z.object({
    identifier: z.string().trim().min(2).max(254), // email veya nickname
  }),
  friendAction: z.object({
    id: uuid,
    action: z.enum(['accept','reject']),
  }),
  groupCreate: z.object({
    name: z.string().trim().min(2).max(64),
  }),
  groupInvite: z.object({
    group_id: uuid,
    invitee_id: uuid,
  }),
  groupAction: z.object({
    id: uuid,
    action: z.enum(['accept','reject']),
  }),
};

function validate(schemaName) {
  return (req, res, next) => {
    const schema = schemas[schemaName];
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'validation_error',
        details: parsed.error.issues.map(i => ({ path: i.path, message: i.message })),
      });
    }
    req.body = parsed.data;
    return next();
  };
}

module.exports = { validate, schemas };