# SMVDU-Setu

A comprehensive academic management system for Shri Mata Vaishno Devi University (SMVDU) that facilitates student and faculty interactions, internship tracking, and project submissions.

## Description

SMVDU-Setu is a full-stack web application designed to streamline academic processes between students and professors. The platform provides role-based access for students and faculty members, enabling seamless management of internship applications, project submissions, and academic records. Built with modern web technologies, it offers a responsive and intuitive interface for managing academic workflows.

## Features

### For Students
- **Student Dashboard**: Personalized dashboard with academic information and quick access to features
- **Internship Applications**: Submit and track internship applications with document uploads
- **Project Submissions**: Submit project details within defined submission windows
- **Profile Management**: View and manage personal academic information
- **Real-time Status Updates**: Track application and submission statuses

### For Professors
- **Professor Dashboard**: Faculty-specific dashboard with profile management
- **Submission Window Management**: Create and manage submission windows for projects and internships
- **Student Supervision**: View and manage student submissions under your supervision
- **Profile Information**: Display faculty designation, school, and contact information
- **Authentication**: Secure login with JWT-based authentication

### General Features
- **Role-Based Access Control**: Separate authentication flows for students and professors
- **Submission Scheduling**: Time-controlled submission windows with start and end dates
- **Document Upload**: Support for document uploads (Word documents) for submissions
- **Responsive Design**: Mobile-friendly interface built with Tailwind CSS
- **Hot Reload**: Development server with hot module replacement for rapid development
- **Secure Authentication**: JWT-based authentication with bcrypt password hashing
- **Database Integration**: PostgreSQL database for persistent data storage

## Tech Stack

### Frontend
- **React 19**: Modern React library for building user interfaces
- **TypeScript 5.9**: Type-safe JavaScript for enhanced development experience
- **Vite 8**: Fast build tool and development server
- **Tailwind CSS v4**: Utility-first CSS framework for styling
- **React Router DOM 7**: Client-side routing for navigation
- **Lucide React**: Icon library for beautiful, consistent icons

### Backend
- **Express 5**: Fast, unopinionated web framework for Node.js
- **Node.js**: JavaScript runtime for server-side logic
- **PostgreSQL (pg)**: Relational database for data persistence
- **JWT (jsonwebtoken)**: JSON Web Tokens for secure authentication
- **bcryptjs**: Password hashing for security
- **CORS**: Cross-Origin Resource Sharing support
- **Express Rate Limit**: API rate limiting for security
- **Multer**: Middleware for handling multipart/form-data (file uploads)
- **Mammoth**: Library for converting Word documents to HTML

### Development Tools
- **TypeScript**: Static type checking
- **oxfmt**: Code formatting
- **@vitejs/plugin-react**: Vite plugin for React
- **@tailwindcss/vite**: Vite plugin for Tailwind CSS

## Installation Steps

### Prerequisites
- Node.js (version 22.0.0 or higher recommended)
- PostgreSQL database
- npm package manager

### Step 1: Clone the Repository
```bash
git clone <repository-url>
cd SMVDU-Setu-main
```

### Step 2: Install Dependencies
```bash
npm install
```

### Step 3: Database Setup
Create a PostgreSQL database and run the necessary SQL scripts to create the required tables. The application expects the following tables:
- `student_login`
- `professor_login`
- `internship`
- `submission_window`
- (Additional tables as defined in server/index.js)

### Step 4: Configure Environment Variables
Copy `.env.example` to `.env` in the project root and set your local PostgreSQL credentials and a unique, random JWT secret. The `.env` file is ignored by Git and is loaded by the project start scripts.
```env
# Database Configuration
DB_HOST=localhost
DB_PORT=5432
DB_NAME=smvdu_setu_db
DB_USER=your_db_user
DB_PASSWORD=your_db_password

# JWT Secret
JWT_SECRET=replace_with_a_long_random_secret

# Server Configuration
PORT=8443
NODE_ENV=development
JWT_EXPIRES=30m
```

### Step 5: Start the Development Server
```bash
npm start
```

This command will start both the Vite development server and the Express backend server concurrently.

To import students from a local CSV file, use `npm run import:students -- student_login.csv`. The CSV is ignored by Git because it may contain plaintext passwords; keep it private and delete it when it is no longer needed.

The application will be available at `http://localhost:8443`

## Usage Instructions

### Starting the Application
Run the following command to start both the frontend and backend servers:
```bash
npm start
```

Alternatively, you can start them separately:
```bash
# Start the backend server
npm run server

# Start the frontend development server (in a new terminal)
npm run dev
```

### Building for Production
```bash
npm run build
```

### Previewing Production Build
```bash
npm run preview
```

### Formatting Code
```bash
npm run format
```

### Accessing the Application
- Open your browser and navigate to `http://localhost:8443`
- Choose your role (Student or Professor) from the login page
- Enter your credentials to access your respective dashboard

### Student Workflow
1. Log in with student credentials
2. View dashboard with personal information
3. Navigate to Internship section to submit applications
4. Upload required documents (Word format)
5. Track application status
6. Submit projects during active submission windows

### Professor Workflow
1. Log in with professor credentials
2. View dashboard with faculty profile information
3. Create submission windows for projects/internships
4. Set start and end dates for submissions
5. View and manage student submissions
6. Monitor submission progress

## Environment Variables

The application uses the following environment variables (configure in `.env` file):

| Variable | Description | Required | Default |
|----------|-------------|----------|---------|
| `DB_HOST` | PostgreSQL database host | Yes | localhost |
| `DB_PORT` | PostgreSQL database port | Yes | 5432 |
| `DB_NAME` | Database name | Yes | - |
| `DB_USER` | Database username | Yes | - |
| `DB_PASSWORD` | Database password | Yes | - |
| `JWT_SECRET` | Secret key for JWT token signing | Yes | - |
| `JWT_EXPIRES` | JWT token lifetime | No | 30m |
| `PORT` | Server port | No | 8443 |
| `NODE_ENV` | Environment (development/production) | No | development |
| `FIGMA_PUBLIC_URL` | Public URL for Figma deployment | No | - |
| `FIGMA_DEV_SERVER_HOST` | Dev server host | No | 0.0.0.0 |

## Screenshots

### Login Page
![Login Page](screenshots/login-page.png)
*Login interface with role selection for students and professors*

### Student Dashboard
![Student Dashboard](screenshots/student-dashboard.png)
*Student dashboard showing personal information and quick access to features*

### Professor Dashboard
![Professor Dashboard](screenshots/professor-dashboard.png)
*Professor dashboard with faculty profile information and management tools*

### Internship Submission
![Internship Submission](screenshots/internship-submission.png)
*Internship application form with document upload functionality*

### Submission Window Management
![Submission Window](screenshots/submission-window.png)
*Professor interface for creating and managing submission windows*

## Project Structure

```
SMVDU-Setu-main/
├── .figma/                 # Figma Make configuration
├── .vscode/                # VS Code settings
├── dist/                   # Production build output
├── node_modules/           # Dependencies
├── public/                 # Static assets
├── server/                 # Express backend
│   └── index.js           # Server entry point with API routes
├── src/                   # Source code
│   ├── components/        # Reusable React components
│   ├── pages/            # Page components
│   ├── screens/          # Screen components (dashboards)
│   ├── App.tsx           # Main application component
│   ├── index.css         # Global styles and Tailwind import
│   └── main.tsx          # React entry point
├── index.html             # HTML shell
├── package.json           # Dependencies and scripts
├── tsconfig.json          # TypeScript configuration
├── vite.config.ts         # Vite configuration
└── README.md             # This file
```

## API Endpoints

### Authentication
- `POST /api/student/login` - Student login
- `POST /api/professor/login` - Professor login

### Student Operations
- `GET /api/student/profile` - Get student profile
- `POST /api/internship` - Submit internship application
- `GET /api/submission-window/active` - Get active submission windows

### Professor Operations
- `GET /api/faculty/profile` - Get faculty profile
- `POST /api/submission-window` - Create submission window
- `GET /api/submission-window/active` - Get active submission windows

### Health Check
- `GET /api/health` - Server health check

## Security Features

- **Password Hashing**: All passwords are hashed using bcryptjs before storage
- **JWT Authentication**: Secure token-based authentication for all protected routes
- **Rate Limiting**: API rate limiting to prevent abuse
- **CORS Protection**: Configured CORS for secure cross-origin requests
- **Input Validation**: Server-side validation for all user inputs
- **SQL Injection Prevention**: Parameterized queries for database operations

## Troubleshooting

### Common Issues

**Issue: Multiple lockfiles error**
- **Solution**: Delete `pnpm-lock.yaml` and use `npm` as the package manager

**Issue: Database connection failed**
- **Solution**: Verify PostgreSQL is running and environment variables are correctly set

**Issue: Port already in use**
- **Solution**: Change the `PORT` environment variable or stop the process using port 8443

**Issue: Build errors**
- **Solution**: Clear the cache with `rm -rf node_modules/.vite` and try again

## Contributors

- Development Team - SMVDU

## License

This project is proprietary and confidential. All rights reserved.

## Support

For support and queries, please contact the development team or create an issue in the repository.

---

**Note**: This application is designed for academic use at Shri Mata Vaishno Devi University. Unauthorized access or misuse is prohibited.
