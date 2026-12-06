import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

const SUFFIX = 'SMVDU Setu';

interface PageMeta {
  title: string;
  description?: string;
}

const PUBLIC_META: Record<string, PageMeta> = {
  '/': {
    title: `${SUFFIX} — Internships and Projects`,
    description:
      'SMVDU Setu is a unified academic platform for Shri Mata Vaishno Devi University that connects students with faculty, internship opportunities and projects across departments.',
  },
  '/about': {
    title: `About — ${SUFFIX}`,
    description:
      'A step-by-step guide to how SMVDU Setu works: discovering opportunities, connecting with faculty and building your academic career at Shri Mata Vaishno Devi University.',
  },
  '/login': {
    title: `Sign in — ${SUFFIX}`,
    description:
      'Sign in to SMVDU Setu as a student with your entry number or university email, or as faculty with your Faculty ID or faculty email.',
  },
  '/resume': {
    title: `Resume — ${SUFFIX}`,
    description:
      'A structured guide to writing an academic and professional resume for internships, research projects and campus placements, written for SMVDU students.',
  },
};

const PRIVATE_TITLES: Array<[string, string]> = [
  ['/student/welcome', 'Welcome'],
  ['/student/dashboard', 'Student Dashboard'],
  ['/student/notifications', 'Notifications'],
  ['/panel-allocations', 'Panel Allocations'],
  ['/faculty/dashboard', 'Faculty Dashboard'],
  ['/hod/dashboard', 'HOD Dashboard'],
  ['/internship-coordinator/dashboard', 'Internship Coordinator Dashboard'],
  ['/project-coordinator/dashboard', 'Project Coordinator Dashboard'],
  ['/select-role', 'Select Role'],
];

export function getPageMeta(pathname: string): PageMeta | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (PUBLIC_META[normalized]) return PUBLIC_META[normalized];
  const hit = PRIVATE_TITLES.find(([prefix]) => normalized === prefix || normalized.startsWith(`${prefix}/`));
  return hit ? { title: `${hit[1]} — ${SUFFIX}` } : null;
}

function getDescriptionTag(): HTMLMetaElement {
  let tag = document.head.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (!tag) {
    tag = document.createElement('meta');
    tag.name = 'description';
    document.head.appendChild(tag);
  }
  return tag;
}

/** Sets document.title and the meta description for the current route. */
export function usePageMeta(): void {
  const { pathname } = useLocation();
  useEffect(() => {
    const meta = getPageMeta(pathname);
    if (!meta) return;
    document.title = meta.title;
    if (meta.description) getDescriptionTag().content = meta.description;
  }, [pathname]);
}
