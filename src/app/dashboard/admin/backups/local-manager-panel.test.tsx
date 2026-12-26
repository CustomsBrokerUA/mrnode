import {afterEach,describe,it,expect,vi} from 'vitest';
import {cleanup,render,screen,fireEvent,waitFor,within} from '@testing-library/react';
import {LocalManagerPanel} from './local-manager-panel';
const catalog={revision:7,activeDatabaseId:'live',primaryDatabaseId:'old',busyOperation:false,recoveryVerifiedAt:Date.now(),entries:[{id:'live',label:'Робоча',revision:1,state:'active',managed:true,retentionHold:false},{id:'old',label:'Попередня',revision:2,state:'retired',managed:true,retentionHold:true},{id:'copy',label:'Копія',revision:3,state:'restored',managed:true,retentionHold:false}]};
const response=(body:object)=>new Response(JSON.stringify(body));
describe('owner-local backup panel',()=>{
 afterEach(()=>{cleanup();vi.unstubAllGlobals();});
 it('feature disabled never contacts local operator',()=>{
  const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
  render(<LocalManagerPanel enabled={false} signerSpki={null}/>);
  expect(screen.queryByRole('button',{name:'Підключити'})).toBeNull();expect(fetch).not.toHaveBeenCalled();
 });
 it('shows active, protected and separate copy actions; sends password only to authenticated web endpoint',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(response(catalog)).mockResolvedValueOnce(response({ticket:{fictional:true},signature:'synthetic'})).mockResolvedValueOnce(response({status:'completed',catalog}));
  vi.stubGlobal('fetch',fetch);
  render(<LocalManagerPanel enabled signerSpki={null}/>);
  fireEvent.change(screen.getByLabelText('Код підключення'),{target:{value:'synthetic-pairing'}});
  fireEvent.click(screen.getByRole('button',{name:'Підключити'}));
  await waitFor(()=>expect(screen.getByText('Робоча')).toBeTruthy());
  expect(within(screen.getByRole('heading',{name:'Робоча'}).closest('li')!).queryByRole('button',{name:'Видалити'})).toBeNull();
  expect(within(screen.getByRole('heading',{name:'Попередня'}).closest('li')!).queryByRole('button',{name:'Видалити'})).toBeNull();
  fireEvent.click(within(screen.getByRole('heading',{name:'Копія'}).closest('li')!).getByRole('button',{name:'Перемкнутися'}));
  expect(screen.getByText('Робоча → Копія')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Пароль MRNode для підтвердження дії'),{target:{value:'synthetic-password'}});
  fireEvent.click(screen.getByRole('button',{name:'Підтвердити'}));
  await waitFor(()=>expect(screen.getByText('Операцію підтверджено. Перелік баз оновлено.')).toBeTruthy());
  expect(fetch.mock.calls[1][0]).toBe('/api/admin/backups/ticket');
  expect(JSON.parse(fetch.mock.calls[1][1].body).password).toBe('synthetic-password');
  expect(fetch.mock.calls[2][0]).toBe('http://127.0.0.1:17654/execute');
  expect(JSON.stringify(fetch.mock.calls[2][1])).not.toContain('synthetic-password');
 });
 it('explains a verified return to the old database and does not repeat the switch automatically',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(response(catalog)).mockResolvedValueOnce(response({ticket:{fictional:true},signature:'synthetic'})).mockResolvedValueOnce(new Response(JSON.stringify({code:'source_has_sessions'}),{status:409}));
  vi.stubGlobal('fetch',fetch);
  render(<LocalManagerPanel enabled signerSpki={null}/>);
  fireEvent.change(screen.getByLabelText('Код підключення'),{target:{value:'synthetic'}});
  fireEvent.click(screen.getByRole('button',{name:'Підключити'}));
  await waitFor(()=>expect(screen.getByRole('heading',{name:'Копія'})).toBeTruthy());
  fireEvent.click(within(screen.getByRole('heading',{name:'Копія'}).closest('li')!).getByRole('button',{name:'Перемкнутися'}));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('Пароль MRNode для підтвердження дії'),{target:{value:'synthetic-password'}});
  fireEvent.click(screen.getByRole('button',{name:'Підтвердити'}));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Роботу попередньої бази підтверджено'));
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('button',{name:'Перемкнутися'})).toBeNull();
 });
 it('notifies if loopback could not be reached',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('refused')));
  render(<LocalManagerPanel enabled signerSpki={null}/>);
  fireEvent.change(screen.getByLabelText('Код підключення'),{target:{value:'synthetic'}});
  fireEvent.click(screen.getByRole('button',{name:'Підключити'}));
  await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Не вдалося підключити'));
 });
});
