import { describe, it, expect, vi } from 'vitest';
import { inspectWebsite, assertPublicUrl, parseInspectionHtml } from '../inspector.ts';

const publicResolver = async () => ['93.184.216.34'];
const fixtureHtml = `<html><head><title>  Austin HVAC — Fast   Heating </title>
<meta name="description" content="HVAC pros in Austin">
<meta property="og:title" content="Austin HVAC">
<script src="https://www.googletagmanager.com/gtag/js"></script>
<script src="https://assets.calendly.com/assets/external/widget.js"></script>
<link href="/wp-content/themes/x.css"></head><body>hi</body></html>`;

describe('parseInspectionHtml', () => {
  it('extracts title/meta/OG and detects tech signatures', () => {
    const p = parseInspectionHtml(fixtureHtml);
    expect(p.title).toBe('Austin HVAC — Fast Heating');
    expect(p.metaDescription).toBe('HVAC pros in Austin');
    expect(p.openGraph['og:title']).toBe('Austin HVAC');
    expect(p.hasViewport).toBe(false);
    expect(p.technologies).toEqual(expect.arrayContaining(['WordPress', 'Google Analytics', 'Calendly (booking)']));
  });
});

describe('assertPublicUrl (SSRF guard)', () => {
  it('rejects private IPs, localhost, non-standard ports, credentials', async () => {
    await expect(assertPublicUrl('http://127.0.0.1/admin', publicResolver)).rejects.toThrow('Private');
    await expect(assertPublicUrl('http://192.168.1.5/', publicResolver)).rejects.toThrow('Private');
    await expect(assertPublicUrl('http://169.254.169.254/latest/meta-data/', publicResolver)).rejects.toThrow('Private');
    await expect(assertPublicUrl('http://localhost:11434/', publicResolver)).rejects.toThrow(/Local|Non-standard/);
    await expect(assertPublicUrl('https://example.com:8080/', publicResolver)).rejects.toThrow('Non-standard');
    await expect(assertPublicUrl('https://user:pass@example.com/', publicResolver)).rejects.toThrow('credentials');
    await expect(assertPublicUrl('ftp://example.com/', publicResolver)).rejects.toThrow('Only http');
  });
  it('rejects hostnames resolving to a private IP', async () => {
    await expect(assertPublicUrl('https://sneaky.example.com/', async () => ['10.0.0.8'])).rejects.toThrow('private');
  });
  it('allows ordinary public URLs', async () => {
    await expect(assertPublicUrl('https://example.com/page', publicResolver)).resolves.toBeInstanceOf(URL);
  });
});

describe('inspectWebsite', () => {
  it('returns structured gaps for no-website leads without fetching', async () => {
    const r = await inspectWebsite(null);
    expect(r.reachable).toBe(false);
    expect(r.gaps).toContain('No website URL on record');
  });
  it('inspects a fixture site via injected fetch', async () => {
    const fetchImpl = vi.fn(async () => new Response(fixtureHtml, { status: 200, headers: { 'content-type': 'text/html' } }));
    const r = await inspectWebsite('https://example.com', { fetchImpl: fetchImpl as typeof fetch, resolveHost: publicResolver });
    expect(r.reachable).toBe(true);
    expect(r.title).toContain('Austin HVAC');
    expect(r.gaps).toContain('Missing mobile viewport meta tag');
  });
  it('does not crash on fetch failure', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('ECONNREFUSED'); });
    const r = await inspectWebsite('https://example.com', { fetchImpl: fetchImpl as typeof fetch, resolveHost: publicResolver });
    expect(r.reachable).toBe(false);
    expect(r.error).toBeTruthy();
  });
  it('blocks redirect to a private IP', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } }));
    const r = await inspectWebsite('https://example.com', { fetchImpl: fetchImpl as typeof fetch, resolveHost: publicResolver });
    expect(r.reachable).toBe(false);
    expect(r.error).toBeTruthy();
  });
});
