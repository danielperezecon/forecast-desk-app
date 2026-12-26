// Exercise the shipped client logic against real HTTP. This small DOM substitute
// cannot verify layout, browser compatibility, focus behavior or accessibility.
import test from 'node:test'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createDesk } from '../server.ts'
import vm from 'node:vm'
import assert from 'node:assert/strict'
class Element {
  value=''; hidden=false; disabled=false; children=[]; events={}; attrs={}
  addEventListener(event,cb){this.events[event]=cb}
  setAttribute(k,v){this.attrs[k]=v}
  appendChild(el){this.children.push(el);return el}
  append(el){this.appendChild(el)}
  insertRow(){return this.appendChild(new Element())}
  insertCell(){return this.insertRow()}
  replaceChildren(...els){this.children=els}
  getBoundingClientRect(){return {width:560}}
}
async function client(base){
  const html=await (await fetch(base+'/')).text()
  const els=Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Element()]))
  els.role.value='seller'
  const document={getElementById:id=>els[id],createElement:()=>new Element(),
    createElementNS:()=>new Element()}
  const js=readFileSync(new URL('../reference/public/app.js',import.meta.url),'utf8')
  await vm.runInNewContext(js,{document,AbortController,window:new Element(),fetch:(url,opts)=>fetch(base+url,opts)})
  assert.equal(els.error.hidden,true,els.error.textContent)
  return els
}
test('client simulation over HTTP exercises discount rollback, stale approval and a stale delivery retry',async t=>{
  const server=createDesk(':memory:')
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port
  const sales=await client(base)
  assert.equal(sales.forecast.textContent,'180,000')
  sales.discount.value='10';await sales.discount.events.input()
  assert.equal(sales.quote.textContent,'$180,000')
  sales.reset.events.click();assert.equal(sales.quote.textContent,'$170,000')
  await sales.submit.events.click()
  const second=await client(base)
  // Keep the stale delivery regression from the compiled app's browser journey in the reference client too.
  const staleDelivery=await client(base)
  for(const x of [sales,second,staleDelivery]){x.role.value='reviewer';x.role.events.change()}
  assert.equal(second.approve.disabled,false)
  await sales.late.events.click()
  assert.equal(sales.forecast.textContent,'195,000')
  await second.approve.events.click()
  assert.equal(second.error.hidden,false);assert.equal(second.approve.disabled,true)
  await second.refresh.events.click()
  assert.equal(second.stage.textContent,'Draft')
  sales.role.value='seller';sales.role.events.change()
  await sales.submit.events.click()
  await second.refresh.events.click();await second.approve.events.click()
  assert.equal(second.stage.textContent,'Approved')
  assert.equal(second.history.children.length,5)
  assert.equal(second.lines.children.length,6)
  await staleDelivery.late.events.click()
  assert.equal(staleDelivery.stage.textContent,'Approved')
  assert.equal(staleDelivery.history.children.length,5)
  assert.match(staleDelivery.status.textContent,/Already recorded/)
})
