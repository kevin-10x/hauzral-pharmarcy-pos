import bcrypt from 'bcryptjs';
import { first, all, run, json, authenticate, signJwt } from '../utils/d1.js';

const ALLOWED_ROLES = ['admin', 'manager', 'pharmacist', 'cashier'];

function isDemoMode(env) {
  return env?.DEMO_MODE === true || env?.DEMO_MODE === 'true';
}

function getJwtSecret(env) {
  return env?.JWT_SECRET || '';
}

function sanitizeUser(user) {
  if (!user) return null;
  const {
    password: _pw,
    reset_token: _rt,
    reset_expires: _re,
    pin,
    ...safe
  } = user;
  return {
    ...safe,
    has_pin: Boolean(pin),
  };
}

function generateSecurePin() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
}

function generateRandomPassword() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyGoogleIdToken(credential, expectedClientId) {
  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
  );
  if (!res.ok) {
    throw new Error('Google token verification failed');
  }
  const payload = await res.json();
  if (!payload || !payload.email) {
    throw new Error('Invalid Google token payload');
  }
  const verified = payload.email_verified === true || payload.email_verified === 'true';
  if (!verified) {
    throw new Error('Google email address is not verified');
  }
  if (expectedClientId && payload.aud !== expectedClientId) {
    throw new Error('Google token audience mismatch');
  }
  return {
    email: String(payload.email).toLowerCase(),
    name: payload.name || '',
    picture: payload.picture || null,
  };
}

export async function authRoutes(request, env, path, db) {
  const parts = path.split('/').filter(Boolean);
  const method = request.method;
  const segment = parts[0] || '';
  const demoMode = isDemoMode(env);

  // Public auth capability configuration for the login screen
  if (method === 'GET' && segment === 'config') {
    return json({
      demo_mode: demoMode,
      google_client_id: env?.GOOGLE_CLIENT_ID || null,
    });
  }

  if (method === 'POST' && segment === 'login') {
    const secret = getJwtSecret(env);
    if (!secret) {
      return json({ error: 'Server authentication secret is not configured' }, 500);
    }

    const body = await request.json().catch(() => ({}));
    const { username, password } = body;

    if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
      return json({ error: 'Username and password are required' }, 400);
    }

    const cleanUsername = username.trim();
    const user = await first(db, 'SELECT * FROM users WHERE username = ? AND is_active = 1', [cleanUsername]);
    if (!user) {
      return json({ error: 'Invalid username or password' }, 401);
    }

    const valid = bcrypt.compareSync(password, user.password);
    if (!valid) {
      return json({ error: 'Invalid username or password' }, 401);
    }

    const now = new Date().toISOString();
    await run(db, 'UPDATE users SET last_login = ? WHERE id = ?', [now, user.id]);
    user.last_login = now;

    const token = await signJwt(
      { id: user.id, username: user.username, role: user.role, full_name: user.full_name },
      secret,
      604800
    );

    return json({ token, user: sanitizeUser(user) });
  }

  if (method === 'POST' && segment === 'forgot-password') {
    const body = await request.json().catch(() => ({}));
    const { identifier } = body;

    if (!identifier || typeof identifier !== 'string') {
      return json({ error: 'Please enter your username or registered email' }, 400);
    }

    const cleanId = identifier.trim();
    const user = await first(
      db,
      'SELECT * FROM users WHERE (username = ? OR email = ?) AND is_active = 1',
      [cleanId, cleanId]
    );

    if (!user) {
      if (demoMode) {
        return json({ error: 'No active staff account found with this username or email' }, 404);
      }
      return json({
        success: true,
        demo_mode: false,
        message: 'If an active staff account matches those details, a recovery request has been logged for the administrator.',
      });
    }

    const resetPin = generateSecurePin();
    const resetPinHash = bcrypt.hashSync(resetPin, 10);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    await run(
      db,
      'UPDATE users SET reset_token = ?, reset_expires = ? WHERE id = ?',
      [resetPinHash, expiresAt, user.id]
    );

    // Log audit event without exposing raw reset codes in the shared notification feed
    await run(
      db,
      `INSERT INTO notifications (user_id, type, title, message, is_read, priority, created_at)
       VALUES (?, 'security', 'Password Reset Requested', ?, 0, 'high', ?)`,
      [user.id, `A password recovery code was requested for staff account ${user.username}.`, new Date().toISOString()]
    );

    const emailMasked = user.email
      ? user.email.replace(/(.{2})(.*)(@.*)/, '$1***$3')
      : `${user.username.slice(0, 2)}*** (internal)`;

    return json({
      success: true,
      demo_mode: demoMode,
      message: demoMode
        ? `Demo recovery code generated for ${user.full_name}.`
        : 'Password recovery request logged. Please contact your pharmacy administrator to complete verification.',
      ...(demoMode ? { demo_reset_pin: resetPin } : {}),
      email_masked: emailMasked,
      username: user.username,
    });
  }

  if (method === 'POST' && segment === 'reset-password') {
    const body = await request.json().catch(() => ({}));
    const { identifier, pin, new_password } = body;

    if (!identifier || !pin || !new_password) {
      return json({ error: 'Username/email, reset code, and new password are required' }, 400);
    }

    if (typeof new_password !== 'string' || new_password.length < 6) {
      return json({ error: 'Password must be at least 6 characters long' }, 400);
    }

    const cleanId = String(identifier).trim();
    const cleanPin = String(pin).trim();

    const user = await first(
      db,
      'SELECT * FROM users WHERE (username = ? OR email = ?) AND is_active = 1',
      [cleanId, cleanId]
    );

    if (!user || !user.reset_token) {
      return json({ error: 'Invalid or expired password reset verification code' }, 400);
    }

    if (user.reset_expires && new Date(user.reset_expires).getTime() < Date.now()) {
      return json({ error: 'Password reset code has expired. Please request a new one.' }, 400);
    }

    const pinValid = user.reset_token.startsWith('$2')
      ? bcrypt.compareSync(cleanPin, user.reset_token)
      : user.reset_token === cleanPin;

    if (!pinValid) {
      return json({ error: 'Invalid or expired password reset verification code' }, 400);
    }

    const hashedPassword = bcrypt.hashSync(new_password, 10);
    const now = new Date().toISOString();

    await run(
      db,
      'UPDATE users SET password = ?, reset_token = NULL, reset_expires = NULL, updated_at = ? WHERE id = ?',
      [hashedPassword, now, user.id]
    );

    await run(
      db,
      `INSERT INTO notifications (user_id, type, title, message, is_read, priority, created_at)
       VALUES (?, 'security', 'Password Updated', 'Your pharmacy account password was successfully reset.', 0, 'normal', ?)`,
      [user.id, now]
    );

    return json({
      success: true,
      message: 'Password reset successfully! You can now sign in with your new password.',
    });
  }

  if (method === 'POST' && segment === 'unlock') {
    const secret = getJwtSecret(env);
    if (!secret) {
      return json({ error: 'Server authentication secret is not configured' }, 500);
    }

    const body = await request.json().catch(() => ({}));
    const { user_id, password, pin } = body;

    if (!user_id || (!password && !pin)) {
      return json({ error: 'User ID and password or PIN are required' }, 400);
    }

    const user = await first(db, 'SELECT * FROM users WHERE id = ? AND is_active = 1', [Number(user_id)]);
    if (!user) {
      return json({ error: 'Active staff account not found' }, 404);
    }

    let isValid = false;
    if (pin && typeof pin === 'string' && user.pin) {
      isValid = user.pin.startsWith('$2')
        ? bcrypt.compareSync(pin.trim(), user.pin)
        : user.pin === pin.trim();
    } else if (password && typeof password === 'string') {
      isValid = bcrypt.compareSync(password, user.password);
    }

    if (!isValid) {
      return json({ error: 'Incorrect station password or PIN' }, 401);
    }

    const now = new Date().toISOString();
    await run(db, 'UPDATE users SET last_login = ? WHERE id = ?', [now, user.id]);
    user.last_login = now;

    const token = await signJwt(
      { id: user.id, username: user.username, role: user.role, full_name: user.full_name },
      secret,
      604800
    );

    return json({ success: true, token, user: sanitizeUser(user) });
  }

  if (method === 'POST' && segment === 'set-pin') {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const body = await request.json().catch(() => ({}));
    const { pin } = body;

    if (!pin || typeof pin !== 'string' || !/^\d{4,8}$/.test(pin.trim())) {
      return json({ error: 'PIN must be 4 to 8 digits' }, 400);
    }

    const hashedPin = bcrypt.hashSync(pin.trim(), 10);
    await run(db, 'UPDATE users SET pin = ?, updated_at = ? WHERE id = ?', [
      hashedPin,
      new Date().toISOString(),
      authUser.id,
    ]);
    return json({ success: true, message: 'Quick Unlock PIN updated successfully' });
  }

  if (method === 'POST' && segment === 'google') {
    const secret = getJwtSecret(env);
    if (!secret) {
      return json({ error: 'Server authentication secret is not configured' }, 500);
    }

    const body = await request.json().catch(() => ({}));
    let email = '';
    let name = '';
    let picture = null;

    if (body.credential && typeof body.credential === 'string') {
      try {
        const verified = await verifyGoogleIdToken(body.credential, env?.GOOGLE_CLIENT_ID || '');
        email = verified.email;
        name = verified.name;
        picture = verified.picture;
      } catch (err) {
        return json({ error: err.message || 'Invalid Google credential' }, 401);
      }
    } else if (demoMode && body.email && typeof body.email === 'string') {
      email = body.email.trim().toLowerCase();
      name = typeof body.name === 'string' ? body.name.trim() : '';
      picture = typeof body.picture === 'string' ? body.picture : null;
    } else {
      return json(
        { error: 'Verified Google Sign-In credential is required (demo Google login is disabled)' },
        403
      );
    }

    if (!email || !email.includes('@')) {
      return json({ error: 'Valid Google email is required' }, 400);
    }

    let user = await first(db, 'SELECT * FROM users WHERE email = ?', [email]);
    const now = new Date().toISOString();

    if (!user) {
      // Provision lowest-privilege role by default; never allow self-assignment to admin
      const requestedRole = typeof body.role === 'string' ? body.role.toLowerCase() : 'cashier';
      const safeRole = demoMode && requestedRole === 'pharmacist' ? 'pharmacist' : 'cashier';

      const baseSlug = email.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').slice(0, 18) || 'staff';
      const randBytes = new Uint16Array(1);
      crypto.getRandomValues(randBytes);
      const username = `${baseSlug}_${100 + (randBytes[0] % 900)}`;
      const randomPassword = bcrypt.hashSync(generateRandomPassword(), 10);
      const fullName = name || email.split('@')[0];

      const res = await run(
        db,
        'INSERT INTO users (username, password, full_name, role, email, avatar, is_active, last_login, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)',
        [username, randomPassword, fullName, safeRole, email, picture || null, now, now]
      );

      user = await first(db, 'SELECT * FROM users WHERE id = ?', [res.lastInsertRowid]);
    } else {
      if (!user.is_active) {
        return json({ error: 'Your pharmacy account has been deactivated. Please contact the administrator.' }, 403);
      }
      await run(db, 'UPDATE users SET avatar = COALESCE(?, avatar), last_login = ?, updated_at = ? WHERE id = ?', [
        picture || null,
        now,
        now,
        user.id,
      ]);
      user.last_login = now;
      if (picture && !user.avatar) {
        user.avatar = picture;
      }
    }

    const token = await signJwt(
      { id: user.id, username: user.username, role: user.role, full_name: user.full_name },
      secret,
      604800
    );

    return json({ token, user: sanitizeUser(user) });
  }

  if (method === 'POST' && segment === 'register') {
    const secret = getJwtSecret(env);
    if (!secret) {
      return json({ error: 'Server authentication secret is not configured' }, 500);
    }

    const authUser = await authenticate(request, env);

    const body = await request.json().catch(() => ({}));
    const { username, password: rawPassword, full_name, role, email, phone } = body;

    if (!username || !rawPassword || !full_name) {
      return json({ error: 'Username, password, and full_name are required' }, 400);
    }

    if (typeof rawPassword !== 'string' || rawPassword.length < 6) {
      return json({ error: 'Password must be at least 6 characters' }, 400);
    }

    if (!authUser) {
      const existingAdmin = await first(db, "SELECT id FROM users WHERE role = 'admin' LIMIT 1");
      if (existingAdmin) {
        return json({ error: 'Registration requires admin authorization' }, 403);
      }
    } else if (authUser.role !== 'admin' && authUser.role !== 'manager') {
      return json({ error: 'Insufficient permissions' }, 403);
    }

    const cleanUsername = String(username).trim();
    const existing = await first(db, 'SELECT id FROM users WHERE username = ?', [cleanUsername]);
    if (existing) {
      return json({ error: 'Username already exists' }, 409);
    }

    const requestedRole = typeof role === 'string' && ALLOWED_ROLES.includes(role) ? role : 'cashier';
    const assignedRole = authUser
      ? (requestedRole === 'admin' && authUser.role !== 'admin' ? 'cashier' : requestedRole)
      : 'admin';

    const hashedPassword = bcrypt.hashSync(rawPassword, 10);
    const now = new Date().toISOString();

    const info = await run(
      db,
      'INSERT INTO users (username, password, full_name, role, email, phone, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
      [cleanUsername, hashedPassword, String(full_name).trim(), assignedRole, email || null, phone || null, now]
    );

    const token = await signJwt(
      { id: info.lastInsertRowid, username: cleanUsername, role: assignedRole, full_name: String(full_name).trim() },
      secret,
      604800
    );

    const newUser = {
      id: info.lastInsertRowid,
      username: cleanUsername,
      full_name: String(full_name).trim(),
      role: assignedRole,
      email: email || null,
      phone: phone || null,
      is_active: 1,
      has_pin: false,
      created_at: now,
    };
    return json({ token, user: newUser }, 201);
  }

  if (method === 'GET' && segment === 'me') {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const user = await first(
      db,
      "SELECT id, username, full_name, role, email, phone, avatar, is_active, two_factor_enabled, last_login, created_at, (CASE WHEN pin IS NOT NULL AND pin != '' THEN 1 ELSE 0 END) as has_pin FROM users WHERE id = ?",
      [authUser.id]
    );
    if (!user) {
      return json({ error: 'User not found' }, 404);
    }
    return json({ ...user, has_pin: Boolean(user.has_pin) });
  }

  if (method === 'GET' && segment === 'users') {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const users = await all(
      db,
      'SELECT id, username, full_name, role, email, phone, avatar, is_active, two_factor_enabled, last_login, created_at FROM users ORDER BY created_at DESC'
    );
    return json(users);
  }

  if (method === 'PUT' && segment === 'users') {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const id = parts[1] ? parseInt(parts[1]) : null;
    if (!id || isNaN(id)) {
      return json({ error: 'User ID is required' }, 400);
    }

    const isAdminOrManager = authUser.role === 'admin' || authUser.role === 'manager';
    if (!isAdminOrManager && authUser.id !== id) {
      return json({ error: 'Insufficient permissions' }, 403);
    }

    const body = await request.json().catch(() => ({}));
    const { full_name, role, email, phone, is_active, password: rawPassword, avatar } = body;

    // Prevent non-admins from escalating roles or toggling active flags
    const safeRole = isAdminOrManager && role && ALLOWED_ROLES.includes(role) ? role : null;
    const finalRole = authUser.role !== 'admin' && safeRole === 'admin' ? null : safeRole;
    const safeIsActive = isAdminOrManager && is_active !== undefined ? (is_active ? 1 : 0) : null;

    const existing = await first(db, 'SELECT id FROM users WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'User not found' }, 404);
    }

    const now = new Date().toISOString();

    if (rawPassword) {
      if (typeof rawPassword !== 'string' || rawPassword.length < 6) {
        return json({ error: 'Password must be at least 6 characters' }, 400);
      }
      const hashedPassword = bcrypt.hashSync(rawPassword, 10);
      await run(
        db,
        `UPDATE users SET full_name = COALESCE(?, full_name), role = COALESCE(?, role), email = COALESCE(?, email), phone = COALESCE(?, phone), avatar = COALESCE(?, avatar), is_active = COALESCE(?, is_active), password = ?, updated_at = ? WHERE id = ?`,
        [full_name ?? null, finalRole, email ?? null, phone ?? null, avatar ?? null, safeIsActive, hashedPassword, now, id]
      );
    } else {
      await run(
        db,
        `UPDATE users SET full_name = COALESCE(?, full_name), role = COALESCE(?, role), email = COALESCE(?, email), phone = COALESCE(?, phone), avatar = COALESCE(?, avatar), is_active = COALESCE(?, is_active), updated_at = ? WHERE id = ?`,
        [full_name ?? null, finalRole, email ?? null, phone ?? null, avatar ?? null, safeIsActive, now, id]
      );
    }

    const updated = await first(
      db,
      'SELECT id, username, full_name, role, email, phone, avatar, is_active, two_factor_enabled, last_login, created_at FROM users WHERE id = ?',
      [id]
    );
    return json(updated);
  }

  if (method === 'DELETE' && segment === 'users') {
    const authUser = await authenticate(request, env);
    if (!authUser) {
      return json({ error: 'Unauthorized' }, 401);
    }
    if (authUser.role !== 'admin' && authUser.role !== 'manager') {
      return json({ error: 'Insufficient permissions' }, 403);
    }

    const id = parts[1] ? parseInt(parts[1]) : null;
    if (!id || isNaN(id)) {
      return json({ error: 'User ID is required' }, 400);
    }

    if (id === authUser.id) {
      return json({ error: 'Cannot deactivate yourself' }, 400);
    }

    const existing = await first(db, 'SELECT id FROM users WHERE id = ?', [id]);
    if (!existing) {
      return json({ error: 'User not found' }, 404);
    }

    await run(db, 'UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?', [new Date().toISOString(), id]);
    return json({ message: 'User deactivated' });
  }

  return json({ error: 'Not found' }, 404);
}
