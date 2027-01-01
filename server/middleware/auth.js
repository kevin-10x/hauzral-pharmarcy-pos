// Legacy Express authentication must not be used. The secure dispatcher owns all sessions.
export function authenticateToken(req,res){return res.status(503).json({error:'Legacy authentication disabled'});}
export function requireRole(){return authenticateToken;}
export function generateToken(){throw new Error('Legacy token issuance disabled');}
