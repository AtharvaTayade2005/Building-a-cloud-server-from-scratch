// Saved SSH public keys. Each person sees only their own; the private key never comes here.
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SshKey } from '../api-types.js';
import { addAudit } from '../db/audit.js';
import { deleteKey, findKey, insertKey, keyNameTaken, listKeys, type SshKeyRow } from '../db/ssh-keys.js';
import type { UserRow } from '../db/users.js';
import { AppError } from '../errors.js';
import { fingerprintOf, isSshPublicKey } from '../security/ssh-keys.js';
import { empty, parse, route, type RouteDeps } from './route.js';

const MAX_KEYS = 10;
const addBody = z.strictObject({
  name: z.string().trim().regex(/^[^\p{C}]{1,60}$/u),
  publicKey: z.string().max(4096).trim().refine(isSshPublicKey),
});

const dto = (k: SshKeyRow): SshKey => ({ id: k.id, name: k.name, fingerprint: k.fingerprint, createdAt: k.created_at });

export function keyRoutes(deps: RouteDeps): void {
  const { db, now } = deps.ctx;
  const audit = (user: UserRow, action: 'key.create' | 'key.delete', name: string, address: string) =>
    addAudit(db, {
      at: now(), actorId: user.id, actorName: user.username, action, targetType: 'key', targetId: name, targetOwnerId: user.id,
      result: 'ok', address,
    });

  route(deps, { method: 'GET', url: '/api/ssh-keys', access: 'user' }, (_req, _reply, { user }) => ({ items: listKeys(db, user.id).map(dto) }));

  route(deps, { method: 'POST', url: '/api/ssh-keys', access: 'user' }, (req, reply, { user }) => {
    const { name, publicKey } = parse(addBody, req.body);
    const id = db
      .transaction(() => {
        if (keyNameTaken(db, user.id, name)) throw new AppError(409, 'NAME_TAKEN');
        if (listKeys(db, user.id).length >= MAX_KEYS) throw new AppError(409, 'TOO_MANY_KEYS');
        const added = insertKey(db, { user_id: user.id, name, public_key: publicKey, fingerprint: fingerprintOf(publicKey), created_at: now() });
        audit(user, 'key.create', name, req.ip);
        return added;
      })
      .immediate();
    reply.code(201);
    return dto(findKey(db, user.id, id) as SshKeyRow);
  });

  route(deps, { method: 'DELETE', url: '/api/ssh-keys/:id', access: 'user' }, (req: FastifyRequest, _reply, { user }) => {
    const text = (req.params as { id: string }).id;
    parse(empty, req.body);
    db.transaction(() => {
      const key = /^\d{1,9}$/.test(text) ? findKey(db, user.id, Number(text)) : undefined;
      if (!key) throw new AppError(404, 'KEY_NOT_FOUND');
      deleteKey(db, key.id);
      audit(user, 'key.delete', key.name, req.ip);
    }).immediate();
    return { ok: true };
  });
}
