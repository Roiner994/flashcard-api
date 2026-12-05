const { supabase } = require('../lib/supabase');

// Authorization: Bearer <jwt de Supabase>. Deja el usuario en req.user.
const requireUser = async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  try {
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data?.user) return res.status(401).json({ error: 'unauthorized' });
    req.user = data.user;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'unauthorized' });
  }
};

module.exports = requireUser;
