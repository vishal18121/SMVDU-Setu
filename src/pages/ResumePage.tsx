import type { ReactNode } from 'react';
import { SiteHeader, SiteFooter } from '@/components/SiteLayout';

// Resume Guidelines Page

const C = {
  navy:      'var(--ds-brand)',
  navyDark:  'var(--ds-brand-hover)',
  navy2:     'var(--ds-navy-bg)',
  orange:    'var(--ds-orange)',
  green:     'var(--ds-green)',
  text:      'var(--ds-ink)',
  textMuted: 'var(--ds-ink-muted)',
  textLight: 'var(--ds-ink-light)',
  border:    'var(--ds-warm-border)',
  bgPage:    'var(--ds-surface)',
  bgCard:    'var(--ds-surface-warm)',
  bgAccent:  'var(--ds-warm-accent)',
  rule:      'var(--ds-border)',
  white:     'var(--ds-surface)',
} as const;

// ─── Sub-components ────────────────────────────────────────────────────────────

function SectionTag({ num, label }: { num: string; label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 28 }}>
      <span style={{
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 13, color: 'var(--ds-ink-light)', letterSpacing: '0.08em',
      }}>{num}</span>
      <div style={{ flex: 1, height: 1, background: 'var(--ds-border)' }} />
      <p style={{
        fontSize: 12, fontWeight: 700, letterSpacing: '0.16em',
        textTransform: 'uppercase', color: 'var(--ds-ink-light)',
      }}>{label}</p>
    </div>
  );
}

function TipBadge({ children }: { children: ReactNode }) {
  return (
    <span style={{
      display: 'inline-block',
      background: 'var(--ds-warm-accent)',
      border: `1px solid var(--ds-warm-border)`,
      borderRadius: 4,
      padding: '2px 10px',
      fontSize: 13, fontWeight: 700, color: 'var(--ds-warm-ink)',
      letterSpacing: '0.04em', textTransform: 'uppercase',
    }}>
      {children}
    </span>
  );
}

function GuidelineBlock({
  number, title, points, tip,
}: {
  number: string;
  title: string;
  points: string[];
  tip?: string;
}) {
  return (
    <div style={{
      background: 'var(--ds-surface-warm)',
      borderRadius: 8,
      padding: '28px 32px',
      borderLeft: `4px solid var(--ds-brand)`,
    }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 14, marginBottom: 16 }}>
        <span style={{
          fontFamily: "'JetBrains Mono', monospace",
          fontSize: 24, fontWeight: 500, color: 'var(--ds-brand-text)',
          opacity: 0.6, lineHeight: 1, flexShrink: 0, minWidth: 32,
        }} aria-hidden="true">{number}</span>
        <h3 style={{ fontSize: 19, fontWeight: 700, color: 'var(--ds-navy-text)', lineHeight: 1.25, margin: 0 }}>
          {title}
        </h3>
      </div>

      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {points.map((pt, i) => (
          <li key={i} style={{ display: 'flex', gap: 10, fontSize: 16, color: 'var(--ds-ink)', lineHeight: 1.65 }}>
            <span style={{
              width: 6, height: 6, borderRadius: '50%',
              background: 'var(--ds-orange)', marginTop: 9, flexShrink: 0,
            }} />
            <span>{pt}</span>
          </li>
        ))}
      </ul>

      {tip && (
        <div style={{
          marginTop: 18, padding: '12px 16px',
          background: 'var(--ds-surface)',
          border: `1px solid var(--ds-warm-border)`,
          borderRadius: 6,
          display: 'flex', alignItems: 'flex-start', gap: 10,
        }}>
          <span style={{ fontSize: 17, flexShrink: 0 }}>💡</span>
          <p style={{ fontSize: 15, color: 'var(--ds-ink-muted)', lineHeight: 1.6, margin: 0 }}>
            <strong style={{ color: 'var(--ds-navy-text)' }}>Pro tip: </strong>{tip}
          </p>
        </div>
      )}
    </div>
  );
}

function DontBlock({ items }: { items: string[] }) {
  return (
    <div style={{
      background: 'var(--ds-x-bg-fff8f8)',
      borderRadius: 8,
      padding: '24px 28px',
      borderLeft: `4px solid var(--ds-x-bd-c62828)`,
    }}>
      <h3 style={{ fontSize: 17, fontWeight: 700, color: 'var(--ds-x-fg-c62828)', marginBottom: 14 }}>
        ✗ &nbsp;Common Mistakes to Avoid
      </h3>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 9 }}>
        {items.map((item, i) => (
          <li key={i} style={{ display: 'flex', gap: 10, fontSize: 15, color: 'var(--ds-ink-muted)', lineHeight: 1.6 }}>
            <span style={{ color: 'var(--ds-x-fg-c62828)', fontWeight: 700, flexShrink: 0 }}>✗</span>
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── Page ──────────────────────────────────────────────────────────────────────

export default function ResumePage() {
  return (
    <div style={{ fontFamily: "'Inter', system-ui, sans-serif", background: 'var(--ds-surface)', minHeight: '100vh', fontSize: 16, color: 'var(--ds-ink)' }}>

      <SiteHeader activePage="Resume" />

      {/* ── Page header banner ─────────────────────────────────────────────────── */}
      <div style={{ background: 'var(--ds-surface-warm)', borderBottom: `1px solid var(--ds-warm-border)` }}>
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '52px 32px 44px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
            <div style={{ width: 28, height: 2, background: 'var(--ds-brand)', borderRadius: 2 }} />
            <span style={{
              fontSize: 12, fontWeight: 700, letterSpacing: '0.18em',
              textTransform: 'uppercase', color: 'var(--ds-brand-text)',
            }}>SMVDU Setu · Career Resources</span>
          </div>

          <h1 style={{
            fontFamily: "'Inter', system-ui, sans-serif", fontStyle: 'normal',
            fontSize: 'clamp(36px, 5vw, 58px)',
            fontWeight: 500, color: 'var(--ds-navy-text)',
            lineHeight: 1.05, letterSpacing: '-0.01em',
            marginBottom: 14,
          }}>
            Resume Building Guide
          </h1>

          <p style={{ fontSize: 18, color: 'var(--ds-ink-muted)', lineHeight: 1.7, maxWidth: 640, marginBottom: 24 }}>
            A structured, actionable guide to crafting a compelling academic and professional
            resume — tailored for SMVDU students applying to internships, research projects,
            and industry positions.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {['Freshers', 'Interns', 'Research Applicants', 'Campus Placements'].map(tag => (
              <TipBadge key={tag}>{tag}</TipBadge>
            ))}
          </div>
        </div>
      </div>

      {/* ── Main content ──────────────────────────────────────────────────────── */}
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '56px 32px 80px' }}>

        {/* ── Section 1: Structure & Format ───────────────────────────────────── */}
        <SectionTag num="01" label="Structure & Format" />
        <h2 style={{
          fontFamily: "'Inter', system-ui, sans-serif", fontStyle: 'normal',
          fontSize: 'clamp(26px, 3vw, 36px)', fontWeight: 500,
          color: 'var(--ds-navy-text)', marginBottom: 8, lineHeight: 1.15,
        }}>
          Get the Structure Right First
        </h2>
        <p style={{ fontSize: 16, color: 'var(--ds-ink-muted)', maxWidth: 620, lineHeight: 1.7, marginBottom: 36 }}>
          A well-structured resume communicates professionalism before the recruiter reads a single word.
          Follow these layout principles consistently.
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(440px, 100%), 1fr))', gap: 18, marginBottom: 48 }}>
          <GuidelineBlock
            number="01"
            title="Length & Page Layout"
            points={[
              'Keep your resume to one page if you have less than 3 years of experience.',
              'Use standard A4 or US Letter dimensions with 0.75–1 inch margins on all sides.',
              'Single-column layouts are safest for ATS systems; two-column only for design roles.',
              'Save and submit as PDF — never Word or Pages — to preserve formatting.',
            ]}
            tip="Most SMVDU internship applications are scanned by ATS before a human reads them. PDF with clean section headings is the safest bet."
          />
          <GuidelineBlock
            number="02"
            title="Font & Visual Hierarchy"
            points={[
              "Use a single professional sans-serif font — Inter, Calibri, or Roboto at 10–12pt body size.",
              'Your name should be the largest element on the page: 18–22pt, bold.',
              'Section headings should be 12–13pt, bold, with a thin bottom border or small caps styling.',
              'Avoid decorative fonts, icons in text, or colored text blocks for ATS compatibility.',
            ]}
          />
          <GuidelineBlock
            number="03"
            title="Section Order (Recommended)"
            points={[
              '① Contact Information — name, email, phone, LinkedIn, GitHub (if relevant).',
              '② Education — most recent first; include GPA if above 7.5/10 or 75%.',
              '③ Skills — technical languages, frameworks, tools, and soft skills.',
              '④ Experience / Internships — reverse chronological, with bullet-point achievements.',
              '⑤ Projects — academic and personal; link to GitHub or live demo where possible.',
              '⑥ Certifications & Awards — only include verified, relevant credentials.',
            ]}
            tip="For research applications, move relevant Publications or Projects above Experience to foreground academic depth."
          />
          <GuidelineBlock
            number="04"
            title="File Naming & Submission"
            points={[
              "Name your file: FirstName_LastName_Resume.pdf — never 'resume_final_v3.pdf'.",
              'Always re-export a fresh PDF before each submission to avoid stale metadata.',
              'Check that the PDF is selectable text — not a scanned image — for ATS parsing.',
              'Remove personal data like date of birth, religion, or a photograph unless explicitly required.',
            ]}
          />
        </div>

        {/* ── Section 2: Content Writing ──────────────────────────────────────── */}
        <SectionTag num="02" label="Content & Writing" />
        <h2 style={{
          fontFamily: "'Inter', system-ui, sans-serif", fontStyle: 'normal',
          fontSize: 'clamp(26px, 3vw, 36px)', fontWeight: 500,
          color: 'var(--ds-navy-text)', marginBottom: 8, lineHeight: 1.15,
        }}>
          Write Content That Gets Noticed
        </h2>
        <p style={{ fontSize: 16, color: 'var(--ds-ink-muted)', maxWidth: 620, lineHeight: 1.7, marginBottom: 36 }}>
          Content quality is what separates an average resume from a shortlisted one.
          Every line should justify its presence.
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(440px, 100%), 1fr))', gap: 18, marginBottom: 28 }}>
          <GuidelineBlock
            number="05"
            title="Writing Strong Bullet Points"
            points={[
              "Use the Action → Task → Result formula: 'Built a CNN model that improved detection accuracy by 12%.'",
              'Start every bullet with a strong past-tense action verb: Designed, Built, Led, Reduced, Automated.',
              'Quantify achievements wherever possible — percentages, time saved, users reached, lines of code.',
              'Limit each role to 3–5 concise bullets; quality over quantity.',
              "Avoid passive phrases like 'Was responsible for' or 'Helped with'.",
            ]}
            tip="If you cannot quantify a result yet, describe the scope: 'Built a REST API serving 3 microservices' is stronger than 'Made a backend API'."
          />
          <GuidelineBlock
            number="06"
            title="Skills Section Best Practices"
            points={[
              'Group skills by category: Languages · Frameworks · Tools · Platforms · Soft Skills.',
              'Only list skills you can discuss confidently in an interview.',
              "Indicate proficiency honestly — avoid inflating 'Expert' for tools you've used once.",
              'Include relevant domain knowledge: Data Structures, OS, DBMS, CN for CS/IT roles.',
              'List technical tools used in your projects — they reinforce your skill claims.',
            ]}
          />
          <GuidelineBlock
            number="07"
            title="Education & Academic Projects"
            points={[
              'List institution, degree, branch, year of graduation, and CGPA (if ≥ 7.0).',
              'Include relevant coursework only if you have no work experience to fill space.',
              "For B.Tech/M.Tech projects, include title, technologies used, and a one-line outcome.",
              'Mention your thesis topic for M.Tech/Ph.D. applicants — faculty reviewers look for this.',
              'Class XII and X marks are relevant until your 2nd year; drop them after 3rd year.',
            ]}
            tip="For SMVDU research internships, highlight your CGPA prominently and link to any lab reports, seminar presentations, or published work."
          />
          <GuidelineBlock
            number="08"
            title="Internship & Experience Entries"
            points={[
              'Include company/lab name, your role title, location, and exact month-year duration.',
              'Describe what you built or contributed — not just the team or technology stack.',
              'Mention the mentor or supervisor role only if it adds context (e.g., under Dr. XYZ).',
              'Even short 4–6 week internships belong on the resume if the work was substantive.',
              'For research internships, mention the paper, dataset, or system you contributed to.',
            ]}
          />
        </div>

        <DontBlock items={[
          "Using a photograph — it introduces unconscious bias and is unnecessary for most technical roles.",
          "Listing every course you've ever taken as a skill or 'experience'.",
          "Writing in first person ('I developed...') — bullet points are already implicitly first-person.",
          "Including high school extracurriculars after your 2nd year of college.",
          "Adding a 'Career Objective' paragraph — replace it with a tight 2-line professional summary.",
          "Spelling or grammar errors — run Grammarly or have a peer review before submitting.",
          "Using tables or text boxes — they break most ATS parsers silently.",
        ]} />

        {/* ── Section 3: Tailoring & Targeting ────────────────────────────────── */}
        <div style={{ marginTop: 56 }}>
          <SectionTag num="03" label="Tailoring & Strategy" />
          <h2 style={{
            fontFamily: "'Inter', system-ui, sans-serif", fontStyle: 'normal',
            fontSize: 'clamp(26px, 3vw, 36px)', fontWeight: 500,
            color: 'var(--ds-navy-text)', marginBottom: 8, lineHeight: 1.15,
          }}>
            Tailor Every Application
          </h2>
          <p style={{ fontSize: 16, color: 'var(--ds-ink-muted)', maxWidth: 620, lineHeight: 1.7, marginBottom: 36 }}>
            A generic resume sent to fifty opportunities is far less effective than a tailored resume
            sent to five well-researched ones.
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(440px, 100%), 1fr))', gap: 18 }}>
            <GuidelineBlock
              number="09"
              title="Matching the Job Description"
              points={[
                "Read the internship or project description carefully — identify the top 5 required skills.",
                "Mirror the exact technology names from the JD in your skills and project bullets.",
                "Move the most relevant projects or experiences to the top of each section.",
                "For SMVDU faculty projects, check the professor's recent publications and align your interest statement accordingly.",
              ]}
              tip="Keep a master resume with everything, then create a trimmed, targeted version for each application."
            />
            <GuidelineBlock
              number="10"
              title="Strengthening Weak Resumes"
              points={[
                "If you lack work experience, lead with a strong Projects section with 3–4 well-described entries.",
                "Contribute to open-source or build personal projects relevant to your target domain.",
                "Earn and list relevant certifications: NPTEL, Coursera, AWS, Google — faculty value these.",
                "Participate in hackathons, coding competitions, or research seminars and document outcomes.",
                "Peer-review your resume with a senior, your faculty mentor, or the SMVDU Career Cell.",
              ]}
            />
          </div>
        </div>

        {/* ── Quick Reference Checklist ────────────────────────────────────────── */}
        <div style={{ marginTop: 52 }}>
          <div style={{
            background: 'var(--ds-surface-warm)',
            borderRadius: 8,
            padding: '32px 36px',
            border: `1px solid var(--ds-warm-border)`,
          }}>
            <h2 style={{
              fontSize: 20, fontWeight: 700, color: 'var(--ds-navy-text)', marginBottom: 6,
            }}>
              ✓ &nbsp;Pre-Submission Checklist
            </h2>
            <p style={{ fontSize: 15, color: 'var(--ds-ink-muted)', marginBottom: 24, lineHeight: 1.6 }}>
              Run through this list before submitting any application on SMVDU Setu.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '8px 32px' }}>
              {[
                'Resume is exactly 1 page (unless PhD/senior research)',
                'Saved and exported as PDF',
                'File named FirstName_LastName_Resume.pdf',
                'No spelling or grammar errors',
                'Contact email is professional (not username123@)',
                'GPA listed if 7.5+ or left out if below',
                'All dates are consistent (Month Year format)',
                'No personal photo, DOB, or religion listed',
                'Every bullet starts with a past-tense action verb',
                'At least one quantified achievement per role',
                'Skills match the requirements of this specific opportunity',
                'GitHub / portfolio link is live and up-to-date',
              ].map((item, i) => (
                <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '5px 0' }}>
                  <span style={{
                    width: 18, height: 18, borderRadius: 4,
                    border: `2px solid var(--ds-green)`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    flexShrink: 0, marginTop: 1,
                  }}>
                    <span style={{ fontSize: 12, color: 'var(--ds-green)', fontWeight: 700 }}>✓</span>
                  </span>
                  <span style={{ fontSize: 15, color: 'var(--ds-ink)', lineHeight: 1.55 }}>{item}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── Bottom note ──────────────────────────────────────────────────────── */}
        <div style={{ marginTop: 48, textAlign: 'center', paddingBottom: 8 }}>
          <p style={{ fontSize: 15, color: 'var(--ds-ink-light)', lineHeight: 1.7 }}>
            For personalised feedback, visit the <strong style={{ color: 'var(--ds-brand-text)' }}>SMVDU Career & Placement Cell</strong>
            &nbsp;or reach out to your department's faculty advisor.<br />
            This guide is maintained by the SMVDU Setu Academic Platform team.
          </p>
        </div>

      </div>

      <SiteFooter />
    </div>
  );
}
