// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sampleXml } from '@/lib/declaration-pdf/fixture.testdata';
const fakes=vi.hoisted(()=>({source:vi.fn()}));
vi.mock('@/lib/declaration-pdf/archive-source',()=>({getDeclarationPdfSource:fakes.source}));
import { GET } from './route';

const call = () => GET(new Request('http://localhost/api/archive/pdf/example'),{params:Promise.resolve({id:'example'})});
describe('Declaration PDF download',()=>{
  afterEach(()=>vi.resetAllMocks());
  it('does not disclose whether an inaccessible row exists',async()=>{
    fakes.source.mockResolvedValue(null);
    const r=await call();
    expect(r.status).toBe(404);
    expect(r.headers.get('cache-control')).toBe('private, no-store');
  });
  it('does not invent a full form for a summary-only declaration',async()=>{
    fakes.source.mockResolvedValue({mrn:'example',xmlData:'{"data60_1":{}}'});
    expect((await call()).status).toBe(422);
  });
  it('returns formatted PDF bytes with a private, bounded attachment name',async()=>{
    fakes.source.mockResolvedValue({mrn:null,xmlData:sampleXml});
    const r=await call();
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('application/pdf');
    expect(r.headers.get('content-disposition')).toBe('attachment; filename="MRNode-00UA000000000000XX.pdf"');
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from(await r.arrayBuffer()).subarray(0,5).toString()).toBe('%PDF-');
  });
});
