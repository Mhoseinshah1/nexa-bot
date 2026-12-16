import { z } from 'zod';

export const BUSINESS_DOMAINS = ['VPN', 'DIGITAL'] as const;
export const businessDomainSchema = z.enum(BUSINESS_DOMAINS);
export type BusinessDomain = z.infer<typeof businessDomainSchema>;

export const BUSINESS_DOMAIN_SCOPES = [...BUSINESS_DOMAINS, 'ALL'] as const;
export const businessDomainScopeSchema = z.enum(BUSINESS_DOMAIN_SCOPES);
export type BusinessDomainScope = z.infer<typeof businessDomainScopeSchema>;
