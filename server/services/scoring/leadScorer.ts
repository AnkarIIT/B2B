import type { DeduplicatedProspect } from '../dedupe/jaroWinkler.ts';

export interface LeadScoreResult {
  quickRevenueScore: number;
  longTermScore: number;
  scoringFactors: {
    quickRevenueReasons: string[];
    longTermReasons: string[];
  };
}

/**
 * Deterministic scoring engine evaluating lead readiness and potential value.
 * Uses strict rule-based logic — zero LLM tokens used.
 */
export function calculateLeadScores(prospect: DeduplicatedProspect): LeadScoreResult {
  let quickRevenueScore = 0;
  let longTermScore = 0;

  const quickRevenueReasons: string[] = [];
  const longTermReasons: string[] = [];

  // --- Quick Revenue Score Evaluation ---
  if (!prospect.websiteUrl) {
    quickRevenueScore += 35;
    quickRevenueReasons.push('Missing website URL: Immediate opportunity for web development / landing page service.');
  } else if (prospect.websiteUrl.startsWith('http://') && !prospect.websiteUrl.startsWith('https://')) {
    quickRevenueScore += 20;
    quickRevenueReasons.push('Insecure HTTP site: Quick win by offering SSL migration & domain security hardening.');
  } else {
    longTermScore += 30;
    longTermReasons.push('Established active website: Has existing digital footprint to integrate with.');
  }

  if (!prospect.phone) {
    quickRevenueScore += 20;
    quickRevenueReasons.push('Missing direct phone number: Business lacks optimized contact channel.');
  } else {
    longTermScore += 25;
    longTermReasons.push('Verified phone number: Direct contact channel active.');
  }

  if (!prospect.address) {
    quickRevenueScore += 15;
    quickRevenueReasons.push('Incomplete street address: High potential for local SEO & Google Business Profile optimization.');
  } else {
    longTermScore += 20;
    longTermReasons.push('Physical address verified: Established local presence.');
  }

  if (prospect.normalizedDomain) {
    if (
      prospect.normalizedDomain.includes('gmail.com') ||
      prospect.normalizedDomain.includes('yahoo.com') ||
      prospect.normalizedDomain.includes('hotmail.com')
    ) {
      quickRevenueScore += 15;
      quickRevenueReasons.push('Using free webmail domain: Clear opportunity for professional email setup.');
    } else {
      longTermScore += 15;
      longTermReasons.push('Custom brand domain active: Indicates existing business infrastructure.');
    }
  }

  if (prospect.lat && prospect.lng) {
    longTermScore += 10;
    longTermReasons.push('Geocoded location confirmed: Accessible for targeted regional operations.');
  } else {
    quickRevenueScore += 15;
    quickRevenueReasons.push('Missing map coordinates: Map listing optimization opportunity.');
  }

  // Cap scores strictly between 0 and 100
  quickRevenueScore = Math.min(100, Math.max(0, quickRevenueScore));
  longTermScore = Math.min(100, Math.max(0, longTermScore));

  return {
    quickRevenueScore,
    longTermScore,
    scoringFactors: {
      quickRevenueReasons,
      longTermReasons,
    },
  };
}
