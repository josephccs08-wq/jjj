const AdmZip = require('adm-zip');

module.exports.config = {
  api: {
    bodyParser: {
      sizeLimit: '4.5mb',
    },
  },
};

function getGhHeaders(token) {
  return {
    'Authorization': 'Bearer ' + token.trim(),
    'Accept': 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Vercel-GitHub-Zip-Deployer/1.0'
  };
}

function collectFilesFromZipBuffer(zipBuffer, stripRootFolder) {
  const zip = new AdmZip(zipBuffer);
  const entries = zip.getEntries();
  const rawFiles = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.isDirectory) continue;

    const cleanPath = String(entry.entryName || '').replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..') || cleanPath.startsWith('__MACOSX/') || cleanPath.endsWith('/.DS_Store') || cleanPath === '.DS_Store') {
      continue;
    }

    const buf = entry.getData();
    rawFiles.push({
      path: cleanPath,
      base64: buf.toString('base64'),
      size: buf.length
    });
  }

  if (!stripRootFolder || rawFiles.length === 0) {
    return rawFiles;
  }

  // Cek apakah semua file berada di dalam 1 folder pembungkus terluar yang sama
  const topSegments = new Set();
  let allInsideFolder = true;
  for (let i = 0; i < rawFiles.length; i++) {
    const parts = rawFiles[i].path.split('/');
    if (parts.length < 2) {
      allInsideFolder = false;
      break;
    }
    topSegments.add(parts[0]);
  }

  if (allInsideFolder && topSegments.size === 1) {
    const prefix = Array.from(topSegments)[0] + '/';
    return rawFiles.map(function (item) {
      return {
        path: item.path.slice(prefix.length),
        base64: item.base64,
        size: item.size
      };
    });
  }

  return rawFiles;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method tidak diizinkan. Gunakan POST.' });
  }

  const body = req.body || {};
  const token = (body.token || '').trim();
  const repoName = (body.repo_name || '').trim();
  const createIfMissing = Boolean(body.create_if_missing);
  const isPrivate = Boolean(body.is_private);
  const description = (body.description || '').trim();
  const branch = (body.branch || 'main').trim() || 'main';
  const commitMessage = (body.commit_message || 'Upload extracted ZIP files').trim();
  const stripRootFolder = Boolean(body.strip_root_folder);
  const zipBase64 = (body.zip_base64 || '').trim();

  if (!token) {
    return res.status(400).json({ success: false, error: 'GitHub Token wajib diisi.' });
  }
  if (!repoName) {
    return res.status(400).json({ success: false, error: 'Nama repositori wajib diisi.' });
  }
  if (!zipBase64) {
    return res.status(400).json({ success: false, error: 'File ZIP wajib dipilih untuk diunggah.' });
  }

  try {
    // 1. Verifikasi user dari token
    const userResp = await fetch('https://api.github.com/user', {
      method: 'GET',
      headers: getGhHeaders(token)
    });
    const userData = await userResp.json();
    if (!userResp.ok) {
      return res.status(userResp.status).json({
        success: false,
        error: 'Autentikasi GitHub gagal.',
        details: userData
      });
    }

    const authLogin = userData.login;
    const owner = (body.owner || '').trim() || authLogin;

    // 2. Cek apakah repositori sudah ada; jika belum dan create_if_missing aktif, buat otomatis
    const repoCheckUrl = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repoName);
    let repoResp = await fetch(repoCheckUrl, {
      method: 'GET',
      headers: getGhHeaders(token)
    });

    if (repoResp.status === 404 && createIfMissing) {
      const createUrl = (owner.toLowerCase() !== String(authLogin).toLowerCase())
        ? 'https://api.github.com/orgs/' + encodeURIComponent(owner) + '/repos'
        : 'https://api.github.com/user/repos';

      const makeResp = await fetch(createUrl, {
        method: 'POST',
        headers: getGhHeaders(token),
        body: JSON.stringify({
          name: repoName,
          private: isPrivate,
          description: description || ('Uploaded via Vercel ZIP Deployer: ' + repoName),
          auto_init: true
        })
      });
      const makeData = await makeResp.json();
      if (!makeResp.ok) {
        return res.status(makeResp.status).json({
          success: false,
          error: 'Gagal membuat repositori baru: ' + (makeData.message || ''),
          details: makeData
        });
      }

      // Beri jeda singkat agar GitHub selesai menginisialisasi default branch
      await new Promise((r) => setTimeout(r, 1200));

      repoResp = await fetch(repoCheckUrl, {
        method: 'GET',
        headers: getGhHeaders(token)
      });
    }

    const repoInfo = await repoResp.json();
    if (!repoResp.ok) {
      return res.status(repoResp.status).json({
        success: false,
        error: 'Repositori tidak ditemukan atau tidak dapat diakses: ' + (repoInfo.message || ''),
        details: repoInfo
      });
    }

    // 3. Ekstrak ZIP dari buffer di memori
    const zipBuffer = Buffer.from(zipBase64, 'base64');
    const extractedFiles = collectFilesFromZipBuffer(zipBuffer, stripRootFolder);

    if (!extractedFiles.length) {
      return res.status(400).json({
        success: false,
        error: 'Tidak ada file yang ditemukan di dalam arsip ZIP setelah diekstrak.'
      });
    }

    const targetBranch = branch || repoInfo.default_branch || 'main';
    const baseRepoApi = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repoName);

    // 4. Ambil ref branch jika sudah ada
    let parentSha = null;
    let baseTreeSha = null;
    const refResp = await fetch(baseRepoApi + '/git/ref/heads/' + encodeURIComponent(targetBranch), {
      method: 'GET',
      headers: getGhHeaders(token)
    });

    if (refResp.ok) {
      const refJson = await refResp.json();
      parentSha = refJson.object && refJson.object.sha;
      if (parentSha) {
        const commitResp = await fetch(baseRepoApi + '/git/commits/' + encodeURIComponent(parentSha), {
          method: 'GET',
          headers: getGhHeaders(token)
        });
        if (commitResp.ok) {
          const commitJson = await commitResp.json();
          baseTreeSha = commitJson.tree && commitJson.tree.sha;
        }
      }
    } else if (refResp.status === 409) {
      // Kasus khusus: Repo ada tapi kosong total (0 commit) -> init commit pertama via Contents API
      const firstFile = extractedFiles[0];
      const initResp = await fetch(baseRepoApi + '/contents/' + encodeURI(firstFile.path), {
        method: 'PUT',
        headers: getGhHeaders(token),
        body: JSON.stringify({
          message: extractedFiles.length === 1 ? commitMessage : ('Initial commit: ' + firstFile.path),
          content: firstFile.base64,
          branch: targetBranch
        })
      });
      const initJson = await initResp.json();
      if (!initResp.ok) {
        return res.status(initResp.status).json({
          success: false,
          error: 'Gagal menginisialisasi repositori kosong pada file ' + firstFile.path,
          details: initJson
        });
      }

      if (extractedFiles.length === 1) {
        return res.status(200).json({
          success: true,
          message: 'Repositori kosong diinisialisasi dan file berhasil diunggah ke GitHub.',
          repository: repoInfo.full_name,
          html_url: repoInfo.html_url,
          branch: targetBranch,
          commit_sha: initJson.commit && initJson.commit.sha,
          uploaded_file_count: 1,
          uploaded_files: [{ path: firstFile.path, size: firstFile.size }]
        });
      }

      // Ambil parentSha & baseTreeSha setelah initial commit berhasil
      parentSha = initJson.commit && initJson.commit.sha;
      baseTreeSha = initJson.commit && initJson.commit.tree && initJson.commit.tree.sha;
    }

    // 5. Buat blob untuk setiap file yang diekstrak
    const treeItems = [];
    for (let i = 0; i < extractedFiles.length; i++) {
      const f = extractedFiles[i];
      const blobResp = await fetch(baseRepoApi + '/git/blobs', {
        method: 'POST',
        headers: getGhHeaders(token),
        body: JSON.stringify({
          content: f.base64,
          encoding: 'base64'
        })
      });
      const blobJson = await blobResp.json();
      if (!blobResp.ok) {
        return res.status(blobResp.status).json({
          success: false,
          error: 'Gagal membuat blob untuk file ' + f.path,
          details: blobJson
        });
      }
      treeItems.push({
        path: f.path,
        mode: '100644',
        type: 'blob',
        sha: blobJson.sha
      });
    }

    // 6. Buat tree baru
    const treePayload = { tree: treeItems };
    if (baseTreeSha) {
      treePayload.base_tree = baseTreeSha;
    }
    const treeResp = await fetch(baseRepoApi + '/git/trees', {
      method: 'POST',
      headers: getGhHeaders(token),
      body: JSON.stringify(treePayload)
    });
    const treeJson = await treeResp.json();
    if (!treeResp.ok) {
      return res.status(treeResp.status).json({
        success: false,
        error: 'Gagal membuat tree di GitHub.',
        details: treeJson
      });
    }

    // 7. Buat commit baru
    const commitPayload = {
      message: commitMessage,
      tree: treeJson.sha
    };
    if (parentSha) {
      commitPayload.parents = [parentSha];
    }

    const newCommitResp = await fetch(baseRepoApi + '/git/commits', {
      method: 'POST',
      headers: getGhHeaders(token),
      body: JSON.stringify(commitPayload)
    });
    const newCommitJson = await newCommitResp.json();
    if (!newCommitResp.ok) {
      return res.status(newCommitResp.status).json({
        success: false,
        error: 'Gagal membuat commit di GitHub.',
        details: newCommitJson
      });
    }

    // 8. Update atau buat branch ref
    if (parentSha) {
      const patchRefResp = await fetch(baseRepoApi + '/git/refs/heads/' + encodeURIComponent(targetBranch), {
        method: 'PATCH',
        headers: getGhHeaders(token),
        body: JSON.stringify({
          sha: newCommitJson.sha,
          force: true
        })
      });
      const patchRefJson = await patchRefResp.json();
      if (!patchRefResp.ok) {
        return res.status(patchRefResp.status).json({
          success: false,
          error: 'Gagal memperbarui branch ' + targetBranch,
          details: patchRefJson
        });
      }
    } else {
      const createRefResp = await fetch(baseRepoApi + '/git/refs', {
        method: 'POST',
        headers: getGhHeaders(token),
        body: JSON.stringify({
          ref: 'refs/heads/' + targetBranch,
          sha: newCommitJson.sha
        })
      });
      const createRefJson = await createRefResp.json();
      if (!createRefResp.ok) {
        return res.status(createRefResp.status).json({
          success: false,
          error: 'Gagal membuat branch ' + targetBranch,
          details: createRefJson
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: 'ZIP berhasil diekstrak dan seluruh file telah diunggah ke GitHub.',
      repository: repoInfo.full_name,
      html_url: repoInfo.html_url,
      branch: targetBranch,
      commit_sha: newCommitJson.sha,
      uploaded_file_count: extractedFiles.length,
      uploaded_files: extractedFiles.map(function (item) {
        return { path: item.path, size: item.size };
      })
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err.message
    });
  }
};
