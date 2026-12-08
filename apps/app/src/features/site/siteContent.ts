/**
 * The words on the public website. Every claim below describes something the app does today (checked against the M8 implementation).
 * Nothing here is a company fact, a contact detail or finished legal wording: the information pages are DRAFTS, marked as such on the
 * page, and anything the operator must supply is written as a visible "[TO BE SUPPLIED: ...]" marker, never invented.
 */
export const NO_MONEY_NOTICE = 'TripMate does not process, hold or transfer money. It records what you tell it and works out who owes whom; any payment happens outside the app.';

/**
 * Landing-page feature groups. Each line was checked against the code (M8 + M8.1): trip covers = lib/photoCatalog.ts (39 photos),
 * split methods + several payers = core expense.ts, the date window = core expenseDays.ts (365 days before, 180 after), invitation
 * lengths = core invite.ts EXPIRY_CHOICES, budgets = features/trips/BudgetTab.tsx (category budgets are admin-only), Insights =
 * app/(app)/insights.tsx and features/trips/InsightsTab.tsx, currencies = core currency.ts (27, fixed per trip), private expenses =
 * scope 'personal'. Nothing that is not built is named here (no conversion between currencies, no payments, no app-store listing).
 */
export const FEATURES = [
  {
    title: 'Organize your trips',
    body: 'Create a trip with its dates, destination and a cover from 39 scenic photographs (or let TripMate pick one). Keep it to yourself or add people to make it a group trip. Search your trips by name. Trip admins can archive a trip, which keeps it read-only in Archived, and restore it later.',
    icon: 'route',
  },
  {
    title: 'Split expenses effortlessly',
    body: 'Split equally, by exact amounts, by percentages or by shares, with one payer or several. Add friends without an account as guests, or invite people with a link and approve who joins.',
    icon: 'split',
  },
  {
    title: 'Know who owes whom',
    body: 'Balances update from every shared expense. Suggested payments show one way to settle up. A repayment counts once it is confirmed: by the person who was paid, by an admin for a guest, or straight away on a trip only you manage.',
    icon: 'scale',
  },
  {
    title: 'Manage your travel budget',
    body: 'Trip admins set a shared trip budget and budgets per category, and everyone can keep a private budget of their own. Each shows what is used and what is left.',
    icon: 'tag',
  },
  {
    title: 'Understand your spending',
    body: 'See where the money went on each trip, by category. Across all your trips, switch between your own spending and the whole trips, with a monthly trend, for all time, this month, this year or dates you choose.',
    icon: 'insights',
  },
  {
    title: 'Travel internationally',
    body: 'Pick one of 27 currencies when you create a trip; every amount in that trip uses it. Set your default currency in your profile. Each trip keeps to its own currency.',
    icon: 'globe',
  },
  {
    title: 'Keep personal expenses private',
    body: 'On a shared trip, mark a cost as Only me. Only you can see it, it counts towards your own spending and budget, and it never changes anyone’s balance.',
    icon: 'lock',
  },
  {
    title: 'Use TripMate in your browser',
    body: 'It runs in your web browser, with a side-navigation layout on wide screens and a phone layout on smaller ones. Your trips stay with your account. Choose Light, Dark or System appearance.',
    icon: 'devices',
  },
] as const;

export const STEPS = [
  { title: 'Create a trip', body: 'Name it, add the destination and dates, choose its currency and, if you like, a cover photo.' },
  { title: 'Invite friends or manage it yourself', body: 'Share an invitation link that lasts 1, 7 or 30 days and approve who joins, or add people by name as guests.' },
  { title: 'Record and split expenses', body: 'Log shared or private costs from up to 365 days before the trip to 180 days after it, split the way you agreed.' },
  { title: 'Track spending and budgets', body: 'Follow balances, budgets and insights as the trip goes on.' },
  { title: 'Settle balances outside TripMate', body: 'Pay each other however you usually do, then record the repayment here. TripMate never moves money.' },
] as const;

/** What TripMate does not do, stated plainly so nobody expects it. */
export const NOT_DOING = [
  'It does not move money, hold money or take payments.',
  'It does not connect to your bank or read your transactions.',
  'It needs an internet connection to save your changes.',
] as const;

/** The screens in the landing page's preview switcher: what each one shows, in plain words. All data in the previews is made up. */
export const PREVIEW_SCREENS = [
  { key: 'trips', label: 'Trips', title: 'All your trips on one screen', points: ['Ongoing, upcoming and completed trips, each with a cover photo.', 'A summary of what you have spent on the current trip.', 'Search your trips by name.'] },
  { key: 'expenses', label: 'Expenses', title: 'Expenses, day by day', points: ['Every cost grouped by the day it happened, with a total per day.', 'Shared costs and your private Only me costs kept apart.', 'Who paid and the category on every row; open one to see the split.'] },
  { key: 'balances', label: 'Balances', title: 'Who owes whom, at a glance', points: ['What each person paid and their share of the cost.', 'Clear Owes, Is owed and Settled labels, never colour alone.', 'Suggested payments to settle up, for you and for the group.'] },
  { key: 'repayments', label: 'Repayments', title: 'Repayments, recorded and confirmed', points: ['Record a payment you made outside TripMate.', 'It stays pending until the person you paid confirms it (or an admin, for a guest).', 'Filter your payments by pending, confirmed, rejected or cancelled.'] },
  { key: 'insights', label: 'Insights', title: 'See where the money went', points: ['Your own spending or the whole trips, across every trip.', 'A breakdown by category and a monthly trend.', 'All time, this month, this year or dates you choose.'] },
  { key: 'budget', label: 'Budget', title: 'Budgets that keep you on track', points: ['A shared trip budget and a private budget only you can see.', 'Category budgets set by trip admins.', 'Progress in words and bars: what is used and what is left.'] },
] as const;

export type PreviewKey = (typeof PREVIEW_SCREENS)[number]['key'];

export type InfoPage = 'photo-credits' | 'about' | 'contact' | 'help' | 'privacy' | 'terms';

export interface InfoSection {
  heading: string;
  body: readonly string[];
}

export interface InfoPageContent {
  title: string;
  intro: string | null;
  sections: readonly InfoSection[];
  /** Legal pages carry the draft notice; they are not to be presented to users as final terms until approved. */
  draft: boolean;
}

const TBS = (what: string) => `[TO BE SUPPLIED: ${what}]`;

// The bundled photographs and their licences (same data as docs/PHOTO_CREDITS.md). CC BY and CC BY-SA require this attribution to be shown.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PHOTO_CREDITS = require('../../../assets/photos/credits.json') as { title: string; author: string; license: string; licenseUrl: string; sourceUrl: string }[];

export const INFO_PAGES: Record<InfoPage, InfoPageContent> = {
  'photo-credits': {
    title: 'Photo credits',
    intro: 'The photographs in TripMate are generic scenery from Wikimedia Commons, used under the licences below. They are decoration and do not show the actual destination of any trip. Photos were resized and recompressed only.',
    draft: false,
    sections: PHOTO_CREDITS.map((c) => ({ heading: c.title, body: [`By ${c.author}. Licence: ${c.license} (${c.licenseUrl}).`, `Source: ${c.sourceUrl}`] })),
  },
  about: {
    title: 'About TripMate',
    intro: 'TripMate helps people keep the costs of a trip clear: who paid, who owes whom, what each person has really spent, and suggested payments to settle up.',
    draft: true,
    sections: [
      {
        heading: 'What it is',
        body: [
          'A trip can be yours alone, a family trip you manage for people without accounts, or a group trip where everyone has their own login. You can split expenses equally, by exact amounts, by percentages or by shares, keep some expenses private, set budgets, record repayments (confirmed by the person paid, or recorded by the owner on a trip they manage alone), and see insights.',
          NO_MONEY_NOTICE,
        ],
      },
      { heading: 'Who runs it', body: [TBS('the legal name of the person or company that operates TripMate, and its registered address, once decided')] },
    ],
  },
  contact: {
    title: 'Contact',
    intro: null,
    draft: true,
    sections: [
      {
        heading: 'How to reach us',
        body: [TBS('a monitored support email address'), TBS('a postal address if one is to be shown'), TBS('expected response time, only if it can be kept')],
      },
    ],
  },
  help: {
    title: 'Help Center',
    intro: 'Practical guidance for using TripMate. TripMate is a record-keeping tool: it never moves money.',
    draft: false,
    sections: [
      {
        heading: 'Create a solo or group trip',
        body: [
          'From Home choose Create a trip, then give it a name, dates and a currency. You become the trip administrator.',
          'A trip with only you on it is a solo trip: it keeps your own costs, budget and insights. It becomes a group trip when a second person joins. If you add friends who have no account, you manage the trip for them (a family trip).',
        ],
      },
      {
        heading: 'Add members, guests and invitations',
        body: [
          'Administrators can add a friend by name (a guest, for someone without an account) and can create an invitation link that lasts 1, 7 or 30 days and can be revoked at any time.',
          'To join with a link, open it and sign in or sign up if asked, then press Request to join. An administrator approves or rejects the request. If a guest placeholder was set up for you, you can ask to take that place so earlier expenses stay with you.',
        ],
      },
      {
        heading: 'Shared and private expenses',
        body: [
          'A shared expense is visible to every current member of the trip and is included in the balances. A private expense is visible only to you, is never included in balances or in other people\u2019s data downloads, and counts towards your own spending and budget.',
          'On a solo trip every expense is yours alone, so there is nothing to choose.',
        ],
      },
      {
        heading: 'Split methods',
        body: [
          'Equally: the cost is divided evenly between the people who share it. Exact amounts: you enter what each person owes. Percentages: each person pays a percentage, which must add up to 100. Shares: each person has a number of shares, such as 2 for a couple and 1 for a single person.',
          'For exact amounts and percentages, the split must add up to the full amount (or 100%). TripMate shows what is still to assign, or how much is over, before it saves.',
        ],
      },
      {
        heading: 'Understand balances',
        body: [
          'The Balances tab shows what each person has paid and their share of the cost. A positive balance means the person is owed money; a negative balance means they owe money. All balances add up to zero.',
          'Suggested payments show a simple way to settle up. They are suggestions only: nothing is sent for you.',
        ],
      },
      {
        heading: 'Record and confirm repayments',
        body: [
          'You pay the person back outside TripMate, for example with UPI, cash or a bank transfer. Then you record the payment in the Repayments tab.',
          'Usually the repayment is pending until the person you paid confirms they received it, or rejects it if it is wrong. Only a confirmed repayment changes the balances. While it is pending, you can cancel it, and a cancelled or rejected payment changes nothing.',
          'If the person you paid is a guest without an account, an administrator can confirm or reject for them, and this is clearly marked.',
          'On a trip that only you manage (you and guests, with no one else logged in), you record the settlement yourself and it counts straight away, labelled Recorded by trip owner because the other person did not confirm it.',
          NO_MONEY_NOTICE,
        ],
      },
      {
        heading: 'Budgets and Insights',
        body: [
          'In a trip\u2019s Budget tab you can set your own private budget. Trip admins set the shared trip budget and the budgets per category. Progress shows how much is used and what is left, and the tab shows your daily average during the trip.',
          'A trip\u2019s Insights tab shows where the money went on that trip, by category, for the whole trip or just your own spending.',
          'The Insights item in the bottom navigation (or the side navigation on a computer) covers all of your trips: switch between My spending and Whole trips, see the category breakdown and a monthly trend, for all time, this month, this year or custom dates. Your own spending is your private expenses plus your share of shared ones.',
        ],
      },
      {
        heading: 'Your account and data',
        body: ['Profile holds your name, an optional UPI ID and your default currency for new trips. Settings holds appearance and Privacy and data, where you can download a copy of your data. A UPI ID, if you add one, is shared with people on your trips to help them pay you.'],
      },
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    intro: 'This draft describes what TripMate actually does with personal data today. It is not yet approved as final wording.',
    draft: true,
    sections: [
      { heading: 'Who is responsible', body: [TBS('operator name, registered address and contact for privacy matters')] },
      {
        heading: 'What we collect',
        body: [
          'Account: your email address and a password (stored by the sign-in service as a hash, never readable by us), or your Google account identity if you choose Continue with Google once it is enabled.',
          'Profile: your display name and, if you add one, a profile photo (a small JPEG).',
          'Trips: trip names, destinations, dates, budgets, who is on a trip and their role, invitations and join requests.',
          'Money records you enter: expenses, how they were split, who paid, repayments and corrections, budgets, and private expenses that only you can see.',
          'Other people you add: names you type for people on a trip who have no account (guests). You should add only a name; do not add other details.',
          'Technical data: your sign-in session on your device. We do not use advertising or analytics trackers.',
        ],
      },
      {
        heading: 'Why we use it',
        body: ['To provide the service you asked for: showing trips and balances to the right people, keeping the history honest, and keeping your account secure. We do not sell personal data and we do not use it for advertising.'],
      },
      {
        heading: 'Who processes it',
        body: ['TripMate uses Supabase (database, sign-in and file storage) and a web host for the website.', TBS('Supabase project region, hosting provider, and Google as a sign-in provider if enabled; any cross-border transfer statement')],
      },
      { heading: 'Who can see it', body: ['Only the people on a trip see its shared records. Private expenses and personal budgets are visible only to their owner, and are not included when another member exports data.'] },
      { heading: 'How long we keep it', body: [TBS('retention periods for accounts, trip records, private expenses, photos, invitations and backups. These must be decided before launch; none is stated here.')] },
      { heading: 'Security', body: ['Access is controlled by the database for every request, passwords are never stored in readable form, profile photos are in private storage, and secret keys are never placed in the app or website. No system is perfectly secure.'] },
      { heading: 'Children', body: ['Accounts are for people aged 18 and over. An adult may add the name of a child as a guest on a trip; add only a name. See the Terms.'] },
      { heading: 'Changes', body: ['If this policy changes materially, you will be told and asked to accept the new version before continuing. Version: draft 0.'] },
    ],
  },
  terms: {
    title: 'Terms and Conditions',
    intro: 'Draft terms for using TripMate. Not yet approved as final wording.',
    draft: true,
    sections: [
      { heading: 'The service', body: ['TripMate is a record-keeping and calculation tool for trip costs. ' + NO_MONEY_NOTICE, 'Balances and suggested payments are calculated from what you and others record. You are responsible for the accuracy of what you enter and for any payment you make outside the app.'] },
      { heading: 'Who may use it', body: ['You must be 18 or older to hold an account.'] },
      { heading: 'Your content', body: ['You keep your records. You allow TripMate to store and show them to the people you choose on a trip. Do not add personal details of other people beyond a name.'] },
      { heading: 'Acceptable use', body: ['Do not misuse the service, attempt to access other people’s data, or interfere with its operation.'] },
      { heading: 'Availability and liability', body: [TBS('availability statement, limitation of liability and governing law, to be settled with legal advice')] },
      { heading: 'Operator', body: [TBS('legal operator identity and contact')] },
    ],
  },
};

export const INFO_ORDER = ['about', 'help', 'privacy', 'terms'] as const satisfies readonly InfoPage[];

export const isInfoPage = (v: string): v is InfoPage => Object.prototype.hasOwnProperty.call(INFO_PAGES, v);

export const PLACEHOLDER_NOTICE =
  'This page is a draft. The final wording has not been approved yet, so nothing here should be read as a final policy, a commitment or contact information. Items marked [TO BE SUPPLIED] are not decided.';
