function getGhHeaders(token) {
  return {
    'Authorization': 'Bearer ' + token.trim(),
    'Accept': 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Vercel-GitHub-Zip-Deployer/1.0'
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method tidak diizinkan. Gunakan POST.' });
  }

  const body = req.body || {};
  const token = (body.token || '').trim();
  const repoName = (body.repo_name || '').trim();
  const owner = (body.owner || '').trim();
  const isPrivate = Boolean(body.is_private);
  const description = (body.description || '').trim();
  const autoInit = body.auto_init !== undefined ? Boolean(body.auto_init) : true;

  if (!token || !repoName) {
    return res.status(400).json({
      success: false,
      error: 'GitHub Token dan Nama Repositori wajib diisi.'
    });
  }

  try {
    const userResp = await fetch('https://api.github.com/user', {
      method: 'GET',
      headers: getGhHeaders(token)
    });
    const userData = await userResp.json();
    if (!userResp.ok) {
      return res.status(userResp.status).json({
        success: false,
        error: 'Token GitHub tidak valid atau kurang izin.',
        details: userData
      });
    }

    const authLogin = userData.login;
    const targetOwner = owner || authLogin;
    const createUrl = (owner && owner.toLowerCase() !== String(authLogin).toLowerCase())
      ? 'https://api.github.com/orgs/' + encodeURIComponent(owner) + '/repos'
      : 'https://api.github.com/user/repos';

    const createPayload = {
      name: repoName,
      private: isPrivate,
      description: description || ('Repository dibuat via Vercel ZIP Deployer: ' + repoName),
      auto_init: autoInit
    };

    const createResp = await fetch(createUrl, {
      method: 'POST',
      headers: getGhHeaders(token),
      body: JSON.stringify(createPayload)
    });
    const repoData = await createResp.json();

    if (!createResp.ok) {
      return res.status(createResp.status).json({
        success: false,
        error: repoData.message || 'Gagal membuat repositori di GitHub.',
        details: repoData
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Repositori berhasil dibuat.',
      owner: (repoData.owner && repoData.owner.login) || targetOwner,
      repo_name: repoData.name,
      full_name: repoData.full_name,
      default_branch: repoData.default_branch || 'main',
      html_url: repoData.html_url,
      clone_url: repoData.clone_url
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
};
