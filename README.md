# SMVDU-Setu

**Academic Internship & Project Management Platform**

SMVDU-Setu is a full-stack academic management platform designed for Shri Mata Vaishno Devi University (SMVDU). It streamlines interactions between students, faculty members, coordinators, and Heads of Departments through centralized internship management, project submissions, evaluation workflows, and academic coordination.

---

## 1. Overview

SMVDU-Setu provides a unified platform for managing academic activities and workflows.

### Core capabilities

- Role-based authentication and authorization.
- Student and faculty dashboards.
- Internship applications and submission workflows.
- Project proposals, submissions, and team management.
- Faculty mentor allocation.
- Internship and project evaluation coordination.
- Submission scheduling and publication workflows.
- Notifications and announcements.
- Document uploads and academic guide access.
- Responsive light and dark interfaces.

## 2. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript 5.9 |
| Build Tool | Vite 8 |
| Styling | Tailwind CSS v4 |
| Routing | React Router DOM 7 |
| Backend | Node.js, Express 5 |
| Database | PostgreSQL |
| Authentication | JWT, HttpOnly cookies |
| Password Security | bcryptjs |
| Document Processing | Mammoth, Multer |
| HTML Sanitization | DOMPurify |
| Testing | node:test, Playwright |
| Formatting | oxfmt |

## 3. System Architecture

The intended deployment architecture separates the frontend, backend, and database.

```text
              Users
                |
                v
       Cloudflare Pages
        React + Vite SPA
                |
          HTTPS / API
                |
                v
          Render
       Express REST API
                |
                v
         Neon PostgreSQL
          Database
```

### Deployment providers

| Component | Provider | Responsibility |
|---|---|---|
| Frontend | Cloudflare Pages | Static frontend hosting |
| Backend | Render | Express API hosting |
| Database | Neon | Managed PostgreSQL |
| Repository | GitHub | Source control |

**Deployment status:** This is the intended hosting architecture. Separate backend startup, frontend API configuration, production CORS, and cookie settings must be configured before deploying.

## 4. Project Structure

```text
SMVDU-Setu/
├── .figma/
├── .kiro/
├── Architecture png/
├── e2e/
│   ├── browser/
│   ├── design/
│   ├── isolated/
│   └── perf/
├── public/
│   └── assets/
├── server/
│   ├── migrations/
│   ├── scripts/
│   ├── tests/
│   └── index.js
├── src/
│   ├── assets/
│   ├── components/
│   ├── context/
│   ├── hooks/
│   ├── pages/
│   └── utils/
├── .env.example
├── .env.e2e.example
├── package.json
├── package-lock.json
├── playwright.config.ts
├── tsconfig.json
├── vite.config.ts
└── README.md
```

## 5. Local Development

### Prerequisites

- Node.js 22 or newer.
- npm.
- PostgreSQL.
- Git.

### Clone the repository

```bash
git clone https://github.com/vishal18121/SMVDU-Setu.git
cd SMVDU-Setu
```

### Install dependencies

```bash
npm install
```

### Configure environment variables

Create a local `.env` file using the example:

```bash
cp .env.example .env
```

On Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Configure the required values:

```env
DB_HOST=localhost
DB_PORT=5432
DB_NAME=smvdu_setu_db
DB_USER=your_db_user
DB_PASSWORD=your_db_password

JWT_SECRET=your_long_random_secret
JWT_EXPIRES=30m

PORT=8443
NODE_ENV=development
```

Never commit `.env` or production credentials.

### Database setup

Create a PostgreSQL database and apply the required schema and migrations using the project's database setup process.

The repository contains SQL migration files under:

```text
server/migrations/
```

Use an isolated database for testing. Never execute test or migration-rehearsal workflows against production unintentionally.

### Start development

```bash
npm run dev
```

The current development setup mounts the Express API into the Vite development server.

Application:

```text
http://localhost:8443
```

## 6. Build and Testing

### Production build

```bash
npm run build
```

The frontend build output is generated in:

```text
dist/
```

### Preview

```bash
npm run preview
```

### Formatting

```bash
npm run format
```

### Testing

The project includes backend unit tests, PostgreSQL integration tests, Playwright browser tests, and UI accessibility verification.

Database-backed tests use a separate isolated PostgreSQL database configured through `.env.e2e`.

```bash
npm run test:e2e:identity
npm run test:e2e:isolated:pg
npm run test:e2e:isolated
npm run test:ui:verify
```

Do not point isolated test workflows at production databases.

## 7. Production Deployment

The planned production environment uses Cloudflare Pages, Render, and Neon.

### Frontend — Cloudflare Pages

Expected configuration:

| Setting | Value |
|---|---|
| Repository | GitHub |
| Production branch | `main` |
| Build command | `npm run build` |
| Build output directory | `dist` |

The frontend must use the deployed backend API URL rather than assuming that `/api` is served by the Vite development server.

### Backend — Render

The Express application will run as an independent Node.js web service.

Before deployment, configure:

- A standalone Express server entry point.
- A production start script.
- Production environment variables.
- Database connection pooling.
- Frontend origin validation and CORS.
- Secure HttpOnly cookie settings.
- Health-check endpoint.
- Appropriate request and upload limits.

### Database — Neon

Create a PostgreSQL database in Neon and configure the backend with its connection details.

Use environment variables rather than embedding credentials in source code.

Production database setup must include:

- Schema and migration verification.
- Restricted database credentials.
- Secure connection configuration.
- Backup and recovery planning.
- Connection pooling appropriate to the hosting environment.

### Important deployment requirement

The current project uses a Vite integration to mount Express under `/api`. This is suitable for the existing combined development workflow but is not, by itself, a standalone Render backend deployment.

The backend/frontend separation must be implemented and tested before treating the three-provider deployment as production-ready.

## 8. Environment Variables

The application currently documents the following configuration:

| Variable | Purpose |
|---|---|
| `DB_HOST` | PostgreSQL host |
| `DB_PORT` | PostgreSQL port |
| `DB_NAME` | Database name |
| `DB_USER` | Database username |
| `DB_PASSWORD` | Database password |
| `JWT_SECRET` | JWT signing secret |
| `JWT_EXPIRES` | JWT expiration |
| `PORT` | Server port |
| `NODE_ENV` | Runtime environment |
| `FIGMA_PUBLIC_URL` | Figma deployment URL |
| `FIGMA_DEV_SERVER_HOST` | Figma development host |

Configure production-specific values in the hosting providers' environment-variable settings. Do not upload secrets to GitHub.

## 9. Security

The application includes:

- bcrypt password hashing.
- JWT-based authentication.
- HttpOnly session cookies.
- Role-based authorization.
- API rate limiting.
- CORS controls.
- Server-side input validation.
- Parameterized SQL queries.
- HTML sanitization for document previews.

Production deployment must additionally verify secure cookie attributes, HTTPS, trusted frontend origins, and secret management.

## 10. API Overview

API routes are currently mounted under `/api`.

| Area | Routes |
|---|---|
| Authentication | `/api/auth/*` |
| Students | `/api/student/*` |
| Internships | `/api/internships`, `/api/internship-submission-form` |
| Projects | `/api/project-submission-form`, `/api/project-teams/*` |
| Faculty | `/api/faculty/*`, `/api/professor/*` |
| HOD | `/api/hod/*` |
| Announcements | `/api/announcements` |
| Health | `/api/health` |

Protected routes require an authenticated session.

## 11. Repository and Contribution

Repository:

https://github.com/vishal18121/SMVDU-Setu

For development:

1. Clone the repository.
2. Create a separate feature branch.
3. Implement and test your changes.
4. Verify the production build.
5. Submit changes through a reviewed pull request.

Never commit database credentials, student records, local backups, or private environment files.

## 12. License and Usage

This project is developed for academic use at Shri Mata Vaishno Devi University.

**Proprietary and confidential. All rights reserved.**

---

**SMVDU-Setu — Connecting Academic Workflows.**
