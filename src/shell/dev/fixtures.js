// Shell preview fixtures (development only, test data). One signed-in user
// per IAM role key, and the organization branding and environment name the
// preview hands the session. The client itself holds no default organization
// name: these values exist only in this development-only module.
// @spec UI-NAV-DEV-004, UI-NAV-DEV-005

/** One fixture user per IAM role key: the seed's made-up staff names, reserved test email domain. */
export const SHELL_FIXTURE_USERS = Object.freeze({
  qas: Object.freeze({
    id: 'USR-0101',
    name: 'Leah Brannigan',
    email: 'test.qas@example.com',
    role: 'qas',
    programCodes: Object.freeze(['HAVEN']),
  }),
  qa_lead: Object.freeze({
    id: 'USR-0102',
    name: 'Renee Castellano',
    email: 'test.qa.lead@example.com',
    role: 'qa_lead',
    programCodes: Object.freeze(['HAVEN']),
  }),
  ops_personnel: Object.freeze({
    id: 'USR-0103',
    name: 'Tasha Whitcomb',
    email: 'test.ops.personnel@example.com',
    role: 'ops_personnel',
    programCodes: Object.freeze(['HAVEN']),
  }),
  ops_lead: Object.freeze({
    id: 'USR-0104',
    name: 'Owen Hartsell',
    email: 'test.ops.lead@example.com',
    role: 'ops_lead',
    programCodes: Object.freeze(['HAVEN']),
  }),
  program_director: Object.freeze({
    id: 'USR-0105',
    name: 'Joanna Kesterson',
    email: 'test.program.director@example.com',
    role: 'program_director',
    programCodes: Object.freeze(['HAVEN']),
  }),
  administrator: Object.freeze({
    id: 'USR-0106',
    name: 'Grant Tollefson',
    email: 'test.administrator@example.com',
    role: 'administrator',
    programCodes: Object.freeze([]),
  }),
});

/** The organization branding and environment name the preview supplies. */
export const SHELL_FIXTURE_BRANDING = Object.freeze({
  organizationName: 'CARE NETWORK',
  endorsementLine: 'CARE NETWORK · CALL QUALITY',
  environmentName: 'Local pilot · synthetic data only',
});
