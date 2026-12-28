// @vitest-environment node
import { expect, it } from 'vitest';
import { PassThrough, Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import AdmZip from 'adm-zip';

it('round-trips a streaming XLSX through both ExcelJS readers', async () => {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', chunk => chunks.push(Buffer.from(chunk)));
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: false });
  const sheet = book.addWorksheet('Export');
  sheet.addRow(['Номер МД', 'Код товару', 'Вартість']).commit();
  sheet.addRow(['SYNTH-001', '0012345678', 1234.56]).commit();
  await book.commit();
  const buffer = Buffer.concat(chunks);

  const ordinary = new ExcelJS.Workbook();
  await ordinary.xlsx.load(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  expect(ordinary.worksheets[0].getRow(2).values).toEqual([, 'SYNTH-001', '0012345678', 1234.56]);

  const rows: ExcelJS.CellValue[][] = [];
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buffer]), {
    entries: 'emit', worksheets: 'emit', sharedStrings: 'cache', hyperlinks: 'ignore', styles: 'ignore',
  });
  for await (const worksheet of reader) {
    for await (const row of worksheet) rows.push(row.values as ExcelJS.CellValue[]);
  }
  expect(rows[1]).toEqual([, 'SYNTH-001', '0012345678', 1234.56]);
});

it('writes and reads extended icon-set formatting that requires UUID v4', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Fixture');
  sheet.addRows([[1], [2], [3]]);
  sheet.addConditionalFormatting({
    ref: 'A1:A3',
    rules: [{
      type: 'iconSet', iconSet: '3Triangles', priority: 1,
      cfvo: [{ type: 'percent', value: 0 }, { type: 'percent', value: 33 }, { type: 'percent', value: 67 }],
    }],
  });
  const buffer = await book.xlsx.writeBuffer();
  const ordinary = new ExcelJS.Workbook();
  await ordinary.xlsx.load(buffer);
  expect(ordinary.worksheets[0].getCell('A3').value).toBe(3);
  const xml = new AdmZip(Buffer.from(buffer)).readAsText('xl/worksheets/sheet1.xml');
  expect(xml).toContain('iconSet="3Triangles"');
  expect(xml).toMatch(/\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}/i);
});
