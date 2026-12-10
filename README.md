# Vercel GitHub Repo & ZIP Deployer

Aplikasi web serverless berbasis **Vercel** yang meniru penuh sistem *Termux GitHub Repo & ZIP Deployer*. Seluruh konfigurasi (GitHub Token, Owner/Org, Nama Repositori, Branch, Pesan Commit, opsi auto-create repo, opsi strip root folder, serta pemilihan file ZIP) diatur langsung di halaman web tanpa `.env`.

## Fitur Lengkap
1. **Buat Repositori Baru (`/api/repo/create`)**: Mendukung pembuatan repositori baru di akun pribadi maupun Organization (Public/Private).
2. **Ekstrak & Deploy ZIP (`/api/deploy-zip`)**:
   - **Otomatis buat repositori jika belum ada** (`create_if_missing`).
   - **Hapus folder pembungkus terluar** (`strip_root_folder`) jika di dalam ZIP hanya terdapat 1 folder utama.
   - Mendukung repositori yang sudah memiliki commit maupun repositori kosong (0 commit).
   - Output log JSON detail di bagian bawah halaman.

## Cara Deploy ke Vercel
1. Ekstrak file ZIP ini dan upload ke repositori GitHub Anda.
2. Import proyek tersebut di dashboard **Vercel** lalu klik **Deploy** (tidak perlu mengatur Environment Variables).
