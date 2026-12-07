// Fabricated data only; no production record or copy of the provided declaration.
const longText = 'Зразок деталей промислового обладнання. '.repeat(52) + 'КІНЕЦЬОПИСУ';
export const sampleMrn = '00UA000000000000XX';
export const sampleXml = `<ccd>
<MRN>${sampleMrn}</MRN><ccd_01_01>ІМ</ccd_01_01><ccd_01_02>40</ccd_01_02><ccd_01_03>АА</ccd_01_03>
<ccd_05_01>5</ccd_05_01><ccd_07_04>ТЕСТ-001</ccd_07_04>
<ccd_19_01>0</ccd_19_01><ccd_22_01>EUR</ccd_22_01><ccd_22_02>00450.00</ccd_22_02>
<ccd_clients><ccd_cl_gr>2</ccd_cl_gr><ccd_cl_name>ТЕСТОВИЙ ВІДПРАВНИК &amp; Ко</ccd_cl_name><ccd_cl_cnt>PL</ccd_cl_cnt></ccd_clients>
<ccd_clients><ccd_cl_gr>8</ccd_cl_gr><ccd_cl_name>ТОВ «ТЕСТОВИЙ ОДЕРЖУВАЧ»</ccd_cl_name><ccd_cl_cnt>UA</ccd_cl_cnt><ccd_cl_code>00123456</ccd_cl_code></ccd_clients>
<ccd_transport><ccd_trn_gr>18</ccd_trn_gr><ccd_trn_name>AA0000AA</ccd_trn_name><ccd_trn_cnt>UA</ccd_trn_cnt></ccd_transport>
<ccd_back><ccd_bk_gr>9</ccd_bk_gr><ccd_back_content>ТЕСТОВА ПРИМІТКА ДО ГРАФИ</ccd_back_content></ccd_back>
<ccd_payments><ccd_pay_code>028</ccd_pay_code><ccd_pay_sum>640.55</ccd_pay_sum><ccd_pay_cur>UAH</ccd_pay_cur><ccd_pay_sp>01</ccd_pay_sp></ccd_payments>
<ccd_54_01>Тестове місто</ccd_54_01><ccd_54_02>Тестовий декларант</ccd_54_02>
${[1,3,2,4,5].map(i=>`<ccd_goods><ccd_32_01>${i}</ccd_32_01><ccd_31_01>${i===1?longText:`ТЕСТОВИЙ ТОВАР ${i}`}</ccd_31_01><ccd_33_01>010100000${i}</ccd_33_01>
<ccd_35_01>0.000</ccd_35_01><ccd_38_01>2.500</ccd_38_01>
<ccd_37_01>40</ccd_37_01><ccd_37_02>00</ccd_37_02><ccd_37_03>AA</ccd_37_03><ccd_37_04>00</ccd_37_04>
<ccd_goods_prv><ccd_doc_code>1801</ccd_doc_code><ccd_doc_name>TEST-PRIOR-${i}</ccd_doc_name><ccd_doc_goods>${i}</ccd_doc_goods></ccd_goods_prv>
<ccd_goods_docs><ccd_doc_code>0380</ccd_doc_code><ccd_doc_name>TEST-INVOICE-${i}</ccd_doc_name><ccd_doc_date_beg>20261207</ccd_doc_date_beg></ccd_goods_docs>
<ccd_goods_pay><ccd_47_code>020</ccd_47_code><ccd_47_base>10.00</ccd_47_base><ccd_47_tax>5</ccd_47_tax><ccd_47_tax_type>%</ccd_47_tax_type><ccd_47_sum>0.50</ccd_47_sum><ccd_47_sp>01</ccd_47_sp></ccd_goods_pay>
<ccd_goods_pay><ccd_47_code>099</ccd_47_code><ccd_47_hidden>1</ccd_47_hidden></ccd_goods_pay>
</ccd_goods>`).join('')}
</ccd>`;
