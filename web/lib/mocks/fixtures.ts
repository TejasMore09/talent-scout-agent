/**
 * Realistic, deterministic fixture data for mock mode.
 *
 * Postings are generated from a seed (the run id). Stats, evidence, skills and the brief
 * are then computed from those postings with the same rules as the backend
 * (src/scout/analysis.py: confidence thresholds, outlook points and guard, pay note).
 * So every number in a mock brief matches its evidence. Mock-only: the real numbers
 * come from the Python backend.
 */
import { formatMoney, formatPercent, plural } from "@/lib/format";
import type {
  BriefRunNotes,
  Confidence,
  ConfidenceKind,
  FxConversion,
  MarketBrief,
  OutlookAssessment,
  OutlookRating,
  PayPeriod,
  PayStats,
  Posting,
  SalaryBucket,
  SkillCount,
  Stats,
} from "@/lib/api/types";

// ---------- Seeded randomness ----------

type Random = () => number;

/** FNV-1a hash: turns a string seed into a 32-bit number. */
function hashString(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Mulberry32: a tiny seeded PRNG, so the same run id always yields the same postings. */
function createRandom(seed: string): Random {
  let state = hashString(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)];
}

function between(random: Random, min: number, max: number): number {
  return min + random() * (max - min);
}

// ---------- Market profiles ----------

interface CountryProfile {
  currency: string;
  companies: readonly string[];
  /** Other cities, used when the search falls back to country-wide postings. */
  cities: readonly string[];
  /** Typical annual pay range (local currency) for a mid-level professional role. */
  salary: { min: number; max: number };
  /** Rounding unit for generated annual salaries. */
  salaryStep: number;
  /** How disclosed salaries are usually quoted in this market. */
  periodMix: readonly (readonly [period: PayPeriod, share: number])[];
}

const COUNTRY_PROFILES: Record<string, CountryProfile> = {
  in: {
    currency: "INR",
    companies: [
      "Flipkart", "Swiggy", "Razorpay", "PhonePe", "Infosys", "Accenture", "Deloitte",
      "Myntra", "Fractal Analytics", "Mu Sigma", "Walmart Global Tech", "Tata Consultancy Services",
      "Target India", "Meesho", "Zeta",
    ],
    cities: ["Mumbai", "Chennai", "Visakhapatnam", "Kandla, Gujarat", "Pune"],
    salary: { min: 600_000, max: 2_600_000 },
    salaryStep: 10_000,
    periodMix: [["monthly", 0.3], ["annual", 0.7]],
  },
  us: {
    currency: "USD",
    companies: [
      "Dell Technologies", "Oracle", "Indeed", "Charles Schwab", "Visa", "H-E-B", "Q2",
      "Expedia Group", "Bumble", "Atlassian", "IBM", "Tesla", "Whole Foods Market", "Workrise",
    ],
    cities: ["Houston, TX", "New Orleans, LA", "Seattle, WA", "Norfolk, VA"],
    salary: { min: 85_000, max: 175_000 },
    salaryStep: 1_000,
    periodMix: [["hourly", 0.15], ["annual", 0.85]],
  },
  gb: {
    currency: "GBP",
    companies: [
      "Monzo", "Deliveroo", "HSBC", "Barclays", "Ocado Technology", "BBC", "Revolut", "Sky",
      "Wise", "Lloyds Banking Group", "Sainsbury's", "Arcadis",
    ],
    cities: ["Aberdeen", "Liverpool", "Southampton", "Glasgow"],
    salary: { min: 38_000, max: 92_000 },
    salaryStep: 500,
    periodMix: [["daily", 0.1], ["hourly", 0.05], ["annual", 0.85]],
  },
};

const PERIOD_MULTIPLIER: Record<PayPeriod, number> = { hourly: 2080, daily: 260, monthly: 12, annual: 1 };
const PERIOD_TEXT: Record<PayPeriod, string> = {
  hourly: "per hour",
  daily: "per day",
  monthly: "per month",
  annual: "per annum",
};

/** Lower-case place names used to guess the country when the user didn't pick one. */
const PLACE_TO_COUNTRY: Record<string, string> = {
  bangalore: "in", bengaluru: "in", mumbai: "in", pune: "in", hyderabad: "in", delhi: "in",
  chennai: "in", india: "in", gurgaon: "in", noida: "in", kochi: "in", kerala: "in",
  texas: "us", austin: "us", dallas: "us", houston: "us", "new york": "us", seattle: "us",
  "san francisco": "us", california: "us", chicago: "us", boston: "us",
  london: "gb", manchester: "gb", edinburgh: "gb", bristol: "gb", leeds: "gb", aberdeen: "gb",
};

/** Region used in "No postings in <city> or <region>" when the search widens. */
const PLACE_TO_REGION: Record<string, string> = {
  kochi: "Kerala", bangalore: "Karnataka", bengaluru: "Karnataka", mumbai: "Maharashtra",
  austin: "Texas", dallas: "Texas", houston: "Texas", london: "Greater London", aberdeen: "Scotland",
};

export function inferCountry(location: string | null): string {
  const text = (location ?? "").toLowerCase();
  const match = Object.entries(PLACE_TO_COUNTRY).find(([place]) => text.includes(place));
  return match ? match[1] : "us";
}

export function regionFor(location: string): string {
  const text = location.toLowerCase();
  const match = Object.entries(PLACE_TO_REGION).find(([place]) => text.includes(place));
  return match ? match[1] : "the surrounding region";
}

export function currencyForCountry(country: string): string {
  return (COUNTRY_PROFILES[country] ?? COUNTRY_PROFILES.us).currency;
}

/** Mock ECB reference rates (units per EUR), as the backend's FX_PER_EUR. */
const FX_PER_EUR: Record<string, number> = {
  EUR: 1, USD: 1.08, GBP: 0.84, INR: 90.5, AUD: 1.64, CAD: 1.49, SGD: 1.45, CHF: 0.95,
};
const FX_RATES_DATE = "2026-12-11";

/** A dated conversion if the user asked for another currency we have a rate for. */
export function fxConversion(local: string, requested: string | null): FxConversion | null {
  if (!requested || requested === local || !(local in FX_PER_EUR) || !(requested in FX_PER_EUR)) return null;
  return {
    from_currency: local,
    to_currency: requested,
    rate: FX_PER_EUR[requested] / FX_PER_EUR[local],
    rate_date: FX_RATES_DATE,
    source: "ECB",
  };
}

/** A skill and the share of postings that typically mention it. */
type SkillWeight = readonly [skill: string, share: number];

const DATA_SKILLS: readonly SkillWeight[] = [
  ["SQL", 0.78], ["Python", 0.56], ["Excel", 0.5], ["Power BI", 0.42], ["Tableau", 0.32],
  ["Stakeholder communication", 0.3], ["Statistics", 0.26], ["A/B testing", 0.15],
  ["Snowflake", 0.12], ["Looker", 0.11], ["dbt", 0.09],
];
const ENGINEERING_SKILLS: readonly SkillWeight[] = [
  ["TypeScript", 0.52], ["AWS", 0.46], ["React", 0.44], ["Python", 0.4], ["SQL", 0.34],
  ["Docker", 0.31], ["CI/CD", 0.3], ["Microservices", 0.27], ["Kubernetes", 0.25],
  ["Java", 0.22], ["Go", 0.14],
];
const TRADES_SKILLS: readonly SkillWeight[] = [
  ["Commercial diving certificate", 0.72], ["MIG/TIG welding", 0.66], ["Offshore safety (BOSIET)", 0.48],
  ["NDT inspection", 0.4], ["Rigging", 0.3], ["Hydraulic tools", 0.26],
];
const GENERAL_SKILLS: readonly SkillWeight[] = [
  ["Communication", 0.56], ["Stakeholder management", 0.5], ["Project management", 0.41],
  ["Excel", 0.4], ["Agile", 0.35], ["Leadership", 0.3], ["Jira", 0.24], ["Budgeting", 0.2],
  ["Reporting", 0.18],
];

function skillPoolFor(role: string): readonly SkillWeight[] {
  const text = role.toLowerCase();
  if (/weld|diver|technician|mechanic|electrician/.test(text)) return TRADES_SKILLS;
  if (/data|analyst|analytics|bi\b/.test(text)) return DATA_SKILLS;
  if (/engineer|developer|software|devops|programmer/.test(text)) return ENGINEERING_SKILLS;
  return GENERAL_SKILLS;
}

/** Title variants and how senior each one pays relative to the base range. */
function titleVariantsFor(role: string): readonly (readonly [title: string, payFactor: number])[] {
  return [
    [role, 1], [role, 1], [`Senior ${role}`, 1.3], [`Senior ${role}`, 1.3],
    [`${role} II`, 1.12], [`Lead ${role}`, 1.5], [`Junior ${role}`, 0.72], [`Associate ${role}`, 0.8],
  ];
}

const DESCRIPTION_TEMPLATES: readonly ((title: string, company: string, skills: string) => string)[] = [
  (title, company, skills) =>
    `${company} is hiring a ${title} to join a growing team. You'll work daily with ${skills}…`,
  (title, company, skills) =>
    `As a ${title} at ${company}, you will own projects end to end. Must have: ${skills}…`,
  (title, company, skills) =>
    `We're looking for a ${title} with hands-on experience in ${skills}. Hybrid, ${company}…`,
];

// ---------- Postings ----------

/** What the backend's pay analysis would conclude about one posting. */
type PayKind = "disclosed" | "predicted" | "none";

/** A generated posting plus what the analysis steps would extract from it. */
export interface GeneratedPosting {
  posting: Posting;
  skills: string[];
  payKind: PayKind;
  /** Detected period of a disclosed salary. */
  period: PayPeriod | null;
  /** Annualised disclosed midpoint in local currency; null if not disclosed or implausible. */
  annualLocal: number | null;
}

export interface MarketContext {
  role: string;
  location: string;
  country: string;
  localCurrency: string;
  requestedCurrency: string | null;
  /** ISO time the stats are computed at; postings are dated in the 30 days before it. */
  asOf: string;
  /** Seed for the generator (the run id). */
  seed: string;
  /** Scarce market: only a few postings, found after broadening to the whole country. */
  scarce: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function pickPeriod(random: Random, mix: CountryProfile["periodMix"]): PayPeriod {
  let roll = random();
  for (const [period, share] of mix) {
    if (roll < share) return period;
    roll -= share;
  }
  return "annual";
}

export function generatePostings(context: MarketContext): GeneratedPosting[] {
  const random = createRandom(context.seed);
  const profile = COUNTRY_PROFILES[context.country] ?? COUNTRY_PROFILES.us;
  const skillPool = skillPoolFor(context.role);
  const titles = titleVariantsFor(context.role);
  const locations = context.scarce
    ? profile.cities
    : [context.location, context.location, context.location, `${context.location} (Hybrid)`];
  const count = context.scarce ? 7 : 44 + Math.floor(random() * 18);
  const asOf = new Date(context.asOf).getTime();
  const idBase = 4_700_000_000 + (hashString(context.seed) % 1_000_000) * 100;

  return Array.from({ length: count }, (_, index): GeneratedPosting => {
    const [title, payFactor] = pick(random, titles);
    const company = random() < 0.04 ? null : pick(random, profile.companies);
    const daysOld = Math.floor(random() ** 1.6 * (context.scarce ? 80 : 30)); // skewed towards recent ads
    const hasDate = random() > 0.03;
    const created = hasDate
      ? new Date(asOf - daysOld * DAY_MS - Math.floor(random() * DAY_MS)).toISOString()
      : null;

    const skills = [...new Set(skillPool.filter(([, share]) => random() < share).map(([skill]) => skill))];
    if (skills.length < 2) skills.push(skillPool[0][0], skillPool[1][0]);
    const uniqueSkills = [...new Set(skills)];

    // Scarce markets: the first two ads always disclose pay, so the "based on only N" note shows.
    const roll = context.scarce && index < 2 ? 0 : random();
    const payKind: PayKind = roll < 0.4 ? "disclosed" : roll < 0.8 ? "predicted" : "none";
    const annual = between(random, profile.salary.min, profile.salary.max) * payFactor;
    const period = payKind === "disclosed" ? pickPeriod(random, profile.periodMix) : null;
    // A few disclosed ranges are unusable (max > 8x min), as on real job boards.
    const ambiguous = payKind === "disclosed" && !(context.scarce && index < 2) && random() < 0.06;

    let salaryMin: number | null = null;
    let salaryMax: number | null = null;
    if (payKind === "predicted") {
      salaryMin = roundTo(annual * 0.9, profile.salaryStep);
      salaryMax = roundTo(annual * 1.15, profile.salaryStep);
    } else if (payKind === "disclosed" && period) {
      const perPeriod = annual / PERIOD_MULTIPLIER[period];
      const step = Math.max(profile.salaryStep / PERIOD_MULTIPLIER[period], 1);
      salaryMin = roundTo(perPeriod * 0.9, step);
      salaryMax = ambiguous ? salaryMin * 10 : roundTo(perPeriod * 1.15, step);
    }
    const annualLocal =
      payKind === "disclosed" && !ambiguous && period && salaryMin !== null && salaryMax !== null
        ? ((salaryMin + salaryMax) / 2) * PERIOD_MULTIPLIER[period]
        : null;

    const template = pick(random, DESCRIPTION_TEMPLATES);
    const payText = period && period !== "annual" ? ` Pay quoted ${PERIOD_TEXT[period]}.` : "";
    const id = String(idBase + index);

    return {
      skills: uniqueSkills,
      payKind,
      period: annualLocal === null ? null : period,
      annualLocal,
      posting: {
        id,
        title,
        company,
        location: pick(random, locations),
        created,
        description: template(title, company ?? "This employer", uniqueSkills.slice(0, 3).join(", ")) + payText,
        salary_min: salaryMin,
        salary_max: salaryMax,
        salary_is_predicted: payKind === "predicted",
        contract_time: random() < 0.88 ? "full_time" : "contract",
        url: `https://example.com/mock-adzuna/${id}`,
      },
    };
  });
}

// ---------- Stats (computed from postings, with evidence) ----------

/**
 * Records the posting ids behind each number as it is computed, like the backend's
 * Evidence class: a number can't be produced without its evidence.
 */
class EvidenceRecorder {
  readonly paths: Record<string, string[]> = {};

  count(path: string, ids: string[]): number {
    this.paths[path] = [...ids];
    return ids.length;
  }

  value<T>(path: string, value: T, ids: string[]): T {
    if (value !== null && value !== undefined) this.paths[path] = [...ids];
    return value;
  }
}

/** Linear-interpolated percentile of an ascending array ("inclusive" quartiles). */
export function percentile(sorted: readonly number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Equal-width histogram over annual values; the last bucket includes its upper edge. */
function salaryBuckets(pairs: [id: string, value: number][], evidence: EvidenceRecorder, bucketCount = 6): SalaryBucket[] {
  if (pairs.length === 0) return [];
  const values = pairs.map(([, value]) => value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (low === high) {
    const ids = pairs.map(([id]) => id);
    return [{ min: low, max: high, count: evidence.count("pay.distribution.0.count", ids), posting_ids: ids }];
  }
  const width = (high - low) / bucketCount;
  return Array.from({ length: bucketCount }, (_, index) => {
    const start = low + index * width;
    const end = low + (index + 1) * width;
    const ids = pairs
      .filter(([, value]) => (value >= start && value < end) || (index === bucketCount - 1 && value === high))
      .map(([id]) => id);
    return {
      min: round2(start),
      max: round2(end),
      count: evidence.count(`pay.distribution.${index}.count`, ids),
      posting_ids: ids,
    };
  });
}

const PAY_HIGH = 20;
const PAY_MEDIUM = 8;
const COUNT_HIGH = 30;
const COUNT_MEDIUM = 10;
const LIMITED_POSTINGS = 10;

/** (level, reason), exactly as the backend's confidence_for. */
export function confidenceFor(
  count: number,
  kind: ConfidenceKind,
  broadenedTwice = false,
  countryFallback = false,
): [Confidence, string] {
  const [high, medium] = kind === "pay" ? [PAY_HIGH, PAY_MEDIUM] : [COUNT_HIGH, COUNT_MEDIUM];
  const unit = kind === "pay" ? "disclosed salaries" : "postings";
  if (countryFallback) return ["Low", `${count} ${unit}, but country-wide postings stand in for the local market`];
  if (broadenedTwice) return ["Low", `${count} ${unit}, but the search had to be broadened twice`];
  if (count >= high) return ["High", `${count} ${unit} (High needs ${high}+)`];
  if (count >= medium) return ["Medium", `${count} ${unit} (Medium needs ${medium}-${high - 1})`];
  return ["Low", `only ${count} ${unit} (fewer than ${medium})`];
}

/** Demand points per signal: more, fresher, wider demand and wider pay spread = harder to hire. */
function outlookPoints(kept: number, share7d: number, distinctEmployers: number, paySpread: number | null) {
  return {
    kept: kept >= 100 ? 2 : kept >= 30 ? 1 : 0,
    share_7d: share7d >= 0.5 ? 2 : share7d >= 0.25 ? 1 : 0,
    distinct_employers: distinctEmployers >= 30 ? 2 : distinctEmployers >= 10 ? 1 : 0,
    pay_spread: paySpread !== null && paySpread >= 1.5 ? 1 : 0,
  };
}

/** Favourable (0-2) / Competitive (3-4) / Hard to fill (5-7), with the backend's low-evidence guard. */
function outlookRating(
  kept: number,
  share7d: number,
  distinctEmployers: number,
  paySpread: number | null,
  broadened: boolean,
  countryFallback: boolean,
): OutlookAssessment {
  const points = outlookPoints(kept, share7d, distinctEmployers, paySpread);
  const total = Object.values(points).reduce((sum, value) => sum + value, 0);
  let rating: OutlookRating = total >= 5 ? "Hard to fill" : total >= 3 ? "Competitive" : "Favourable";
  const limited = kept < LIMITED_POSTINGS || countryFallback;
  let basis: string;
  if (!limited) {
    basis =
      `${total}/7 demand points: ${kept} postings, ${formatPercent(share7d)} posted in the last 7 days, ` +
      `${distinctEmployers} employers, pay spread ${paySpread ?? "n/a"}`;
  } else if (broadened || countryFallback) {
    rating = "Hard to fill";
    const where = countryFallback ? " (country-wide postings used as a proxy)" : "";
    basis = `Only ${kept} postings even after broadening${where}; rating based on limited data`;
  } else {
    rating = rating === "Favourable" ? "Competitive" : rating;
    basis = `Only ${kept} postings; rating based on limited data`;
  }
  return {
    rating,
    total_points: total,
    points,
    signals: { kept, share_7d: share7d, distinct_employers: distinctEmployers, pay_spread: paySpread },
    limited_data: limited,
    basis,
  };
}

function payStats(generated: readonly GeneratedPosting[], context: MarketContext, evidence: EvidenceRecorder): PayStats {
  const fx = fxConversion(context.localCurrency, context.requestedCurrency);
  const rate = fx?.rate ?? 1;
  const ids = (items: readonly GeneratedPosting[]): string[] => items.map((item) => item.posting.id);

  const disclosed = generated.filter((item) => item.payKind === "disclosed");
  const predicted = generated.filter((item) => item.payKind === "predicted");
  const noPay = generated.filter((item) => item.payKind === "none");
  const used = disclosed.filter((item) => item.annualLocal !== null);
  const excluded = disclosed.filter((item) => item.annualLocal === null);
  const pairs: [string, number][] = used.map((item) => [item.posting.id, (item.annualLocal ?? 0) * rate]);
  const usedIds = ids(used);

  const periods: PayStats["periods"] = {};
  for (const period of ["hourly", "daily", "monthly", "annual"] as const) {
    const withPeriod = used.filter((item) => item.period === period);
    if (withPeriod.length > 0) periods[period] = evidence.count(`pay.periods.${period}`, ids(withPeriod));
  }

  const sorted = pairs.map(([, value]) => value).sort((a, b) => a - b);
  const q1 = percentile(sorted, 0.25);
  const q2 = percentile(sorted, 0.5);
  const q3 = percentile(sorted, 0.75);
  const spread = sorted.length >= 2 && q1 !== null && q3 !== null && q1 > 0 ? Math.round((q3 / q1) * 1000) / 1000 : null;
  const share = generated.length === 0 ? 0 : disclosed.length / generated.length;

  return {
    currency: fx ? fx.to_currency : context.localCurrency,
    period: "annual",
    disclosed_count: evidence.count("pay.disclosed_count", ids(disclosed)),
    predicted_only_count: evidence.count("pay.predicted_only_count", ids(predicted)),
    no_pay_count: evidence.count("pay.no_pay_count", ids(noPay)),
    disclosure_share: evidence.value("pay.disclosure_share", Math.round(share * 10000) / 10000, ids(generated)),
    used_count: evidence.count("pay.used_count", usedIds),
    excluded_implausible: evidence.count("pay.excluded_implausible", ids(excluded)),
    periods,
    median: evidence.value("pay.median", q2 === null ? null : round2(q2), usedIds),
    p25: evidence.value("pay.p25", q1 === null ? null : round2(q1), usedIds),
    p75: evidence.value("pay.p75", q3 === null ? null : round2(q3), usedIds),
    spread: evidence.value("pay.spread", spread, usedIds),
    distribution: salaryBuckets(pairs, evidence),
    fx,
    note:
      used.length > 0 && used.length < PAY_MEDIUM
        ? `based on only ${used.length} postings`
        : used.length === 0
          ? "no disclosed pay"
          : null,
  };
}

/** How the search went, which the stats' confidence and outlook guard depend on. */
export interface FetchOutcome {
  fetchAttempts: number; // 1 = first search only, 3 = broadened twice
  countryFallback: boolean;
  postingsFetched: number; // raw, across attempts
}

export function computeStats(generated: readonly GeneratedPosting[], context: MarketContext, fetch: FetchOutcome): Stats {
  const evidence = new EvidenceRecorder();
  const postings = generated.map((item) => item.posting);
  const allIds = postings.map((posting) => posting.id);
  const relevant = evidence.count("postings_relevant", allIds);

  // Recency: cumulative buckets, plus older and unknown dates.
  const asOfMs = new Date(context.asOf).getTime();
  const dated = postings.filter((posting) => posting.created !== null);
  const within = (days: number): string[] =>
    dated.filter((posting) => asOfMs - new Date(posting.created ?? 0).getTime() <= days * DAY_MS).map((posting) => posting.id);
  const le7 = within(7);
  const share7d = dated.length === 0 ? 0 : Math.round((le7.length / dated.length) * 10000) / 10000;
  const recency: Stats["recency"] = {
    le_7d: evidence.count("recency.le_7d", le7),
    le_14d: evidence.count("recency.le_14d", within(14)),
    le_30d: evidence.count("recency.le_30d", within(30)),
    older: evidence.count(
      "recency.older",
      dated.filter((posting) => asOfMs - new Date(posting.created ?? 0).getTime() > 30 * DAY_MS).map((posting) => posting.id),
    ),
    unknown_date: evidence.count("recency.unknown_date", postings.filter((p) => p.created === null).map((p) => p.id)),
    share_7d: dated.length === 0 ? 0 : evidence.value("recency.share_7d", share7d, dated.map((posting) => posting.id)),
  };

  // Employers: grouped case-insensitively; top 5 by count.
  const groups = new Map<string, { name: string; ids: string[] }>();
  const unknownEmployer: string[] = [];
  for (const posting of postings) {
    if (!posting.company?.trim()) {
      unknownEmployer.push(posting.id);
      continue;
    }
    const key = posting.company.trim().toLowerCase();
    const group = groups.get(key) ?? { name: posting.company.trim(), ids: [] };
    group.ids.push(posting.id);
    groups.set(key, group);
  }
  const ranked = [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name));
  const topEmployers = ranked.slice(0, 5).map((group, index) => ({
    name: group.name,
    count: evidence.count(`top_employers.${index}.count`, group.ids),
    posting_ids: group.ids,
  }));
  const named = ranked.flatMap((group) => group.ids);
  const distinct = groups.size === 0 ? 0 : evidence.value("distinct_employers", groups.size, named);

  const pay = payStats(generated, context, evidence);

  const broadened = fetch.fetchAttempts > 1;
  const twice = fetch.fetchAttempts - 1 >= 2;
  const [demand, demandWhy] = confidenceFor(relevant, "demand", twice, fetch.countryFallback);
  const [payLevel, payWhy] = confidenceFor(pay.used_count, "pay", twice, fetch.countryFallback);
  const [skills, skillsWhy] = confidenceFor(relevant, "skills", twice, fetch.countryFallback);
  const [outlookLevel, outlookWhy] = confidenceFor(relevant, "outlook", twice, fetch.countryFallback);
  const outlook = outlookRating(relevant, recency.share_7d, distinct, pay.spread, broadened, fetch.countryFallback);

  const signalSources = {
    kept: "postings_relevant",
    share_7d: "recency.share_7d",
    distinct_employers: "distinct_employers",
    pay_spread: "pay.spread",
  } as const;
  for (const [signal, source] of Object.entries(signalSources)) {
    if (evidence.paths[source]) evidence.paths[`outlook.signals.${signal}`] = evidence.paths[source];
  }

  return {
    as_of: context.asOf,
    postings_fetched: fetch.postingsFetched,
    postings_relevant: relevant,
    recency,
    top_employers: topEmployers,
    distinct_employers: distinct,
    unknown_employer: evidence.count("unknown_employer", unknownEmployer),
    pay,
    confidence: {
      demand,
      pay: payLevel,
      skills,
      outlook: outlookLevel,
      reasons: { demand: demandWhy, pay: payWhy, skills: skillsWhy, outlook: outlookWhy },
    },
    outlook,
    evidence: evidence.paths,
  };
}

/** Counts each skill once per posting; returns the top skills, most mentioned first. */
export function computeSkills(generated: readonly GeneratedPosting[], limit = 10): SkillCount[] {
  const counts = new Map<string, number>();
  for (const { skills } of generated) {
    for (const skill of new Set(skills)) counts.set(skill, (counts.get(skill) ?? 0) + 1);
  }
  const relevant = generated.length;
  return [...counts.entries()]
    .map(([skill, count]) => ({ skill, count, share: relevant === 0 ? 0 : count / relevant }))
    .sort((a, b) => b.count - a.count || a.skill.localeCompare(b.skill))
    .slice(0, limit);
}

// ---------- Brief (wording templated, numbers from stats) ----------

/** The most common title among the postings: a good default for the job ad. */
function mostCommonTitle(generated: readonly GeneratedPosting[], fallback: string): string {
  const counts = new Map<string, number>();
  for (const { posting } of generated) counts.set(posting.title, (counts.get(posting.title) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] ?? fallback;
}

export function buildBrief(
  context: MarketContext,
  generated: readonly GeneratedPosting[],
  stats: Stats,
  skills: readonly SkillCount[],
  runNotes: BriefRunNotes,
  countryFallback: boolean,
): MarketBrief {
  const money = (value: number): string => formatMoney(value, stats.pay.currency);
  const { pay, confidence } = stats;
  // With country-wide postings as a proxy, every insight is Low (contract: country fallback).
  const capped = (level: Confidence): Confidence => (countryFallback ? "Low" : level);
  const employers = stats.top_employers.slice(0, 3);
  const employerPostings = employers.reduce((sum, employer) => sum + employer.count, 0);
  const topSkills = skills.slice(0, 3);
  const payRange = pay.p25 !== null && pay.p75 !== null ? `${money(pay.p25)}–${money(pay.p75)}` : null;

  const insights: MarketBrief["insights"] = [
    {
      finding: `${plural(stats.postings_relevant, "relevant posting")}; ${stats.recency.le_7d} were posted in the past week.`,
      confidence: capped(confidence.demand),
      postings_behind: stats.postings_relevant,
    },
  ];
  if (employers.length > 0) {
    insights.push({
      finding: `${employers.map((employer) => `${employer.name} (${employer.count})`).join(", ")} posted the most roles, out of ${stats.distinct_employers} employers.`,
      confidence: capped(confidence.demand),
      postings_behind: employerPostings,
    });
  }
  if (pay.median !== null && payRange !== null) {
    insights.push({
      finding: `Disclosed pay centres on ${money(pay.median)} a year, with the middle half between ${payRange}${pay.note ? ` (${pay.note})` : ""}.`,
      confidence: capped(confidence.pay),
      postings_behind: pay.used_count,
    });
  }
  insights.push({
    finding: `${formatPercent(pay.disclosure_share)} of postings state a salary; ${pay.predicted_only_count} show only an Adzuna estimate, which is never used.`,
    confidence: capped(confidence.demand),
    postings_behind: stats.postings_relevant,
  });
  if (topSkills.length >= 3) {
    insights.push({
      finding: `${topSkills[0].skill} appears in ${topSkills[0].count} postings (${formatPercent(topSkills[0].share)}), followed by ${topSkills[1].skill} (${topSkills[1].count}) and ${topSkills[2].skill} (${topSkills[2].count}).`,
      confidence: capped(confidence.skills),
      postings_behind: topSkills[0].count,
    });
  }

  const payClause =
    pay.median !== null
      ? `Where pay is disclosed (${plural(pay.used_count, "usable salary", "usable salaries")}), the median is ${money(pay.median)} a year.`
      : "Too few postings disclose pay to give a range.";
  const demandClause = countryFallback
    ? `Postings for ${context.role} in ${context.location} are scarce: even after broadening, only ${stats.postings_relevant} were found, using country-wide postings as a proxy.`
    : `${context.role} hiring in ${context.location} is active, with ${stats.postings_relevant} relevant postings and ${stats.recency.le_7d} in the past week.`;

  return {
    role: context.role,
    location: context.location,
    summary: `${demandClause} ${payClause}${topSkills.length > 0 ? ` Employers most often ask for ${topSkills.map((skill) => skill.skill).join(", ")}.` : ""}`,
    insights,
    recommendations: {
      job_title: mostCommonTitle(generated, context.role),
      salary_band: payRange ? `${payRange} a year (P25–P75 of disclosed pay)` : "Not enough disclosed pay to suggest a band",
      lead_skills: skills.slice(0, 4).map((item) => item.skill),
    },
    hiring_outlook: {
      rating: stats.outlook.rating,
      reason: stats.outlook.limited_data
        ? stats.outlook.basis
        : `${stats.postings_relevant} postings from ${stats.distinct_employers} employers, ${formatPercent(stats.recency.share_7d)} of them posted in the last week.`,
    },
    run_notes: runNotes,
  };
}
