import { getDeclarationPdfSource } from '@/lib/declaration-pdf/archive-source';
import { projectDeclarationPdf } from '@/lib/declaration-pdf/model';
import { renderDeclarationPdf } from '@/lib/declaration-pdf/render';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const privacy = { 'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff' };

function error(message:string, status:number) {
  return Response.json({error:message},{status,headers:privacy});
}

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}) {
  try {
    const { id }=await params;
    const source=await getDeclarationPdfSource(id);
    if (!source) return error('Декларацію не знайдено або немає доступу.',404);
    const declaration=projectDeclarationPdf(source.xmlData,source.mrn);
    if (!declaration) return error('Для PDF потрібні повні й коректні дані декларації.',422);
    const buffer=await renderDeclarationPdf(declaration);
    const suffix=declaration.mrn.replace(/[^A-Za-z\d._-]/g,'-').slice(0,80) || 'copy';
    return new Response(new Uint8Array(buffer),{headers:{
      ...privacy,
      'Content-Type':'application/pdf',
      'Content-Disposition':`attachment; filename="MRNode-${suffix}.pdf"`,
    }});
  } catch {
    return error('Не вдалося сформувати PDF. Спробуйте ще раз.',500);
  }
}
