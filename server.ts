import { createServer, type IncomingMessage } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { desk, Fault } from './store.ts'

const assets = new Map([
  ['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']],
  ['/style.css',['style.css','text/css']]
])

async function parseBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim()!=='application/json')
    throw new Fault(415,'Expected JSON.')
  let size=0
  const parts: Buffer[]=[]
  for await (const part of req) {
    size+=part.length
    if (size>4096) throw new Fault(413,'Request too large.')
    parts.push(part)
  }
  try {return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown}
  catch {throw new Fault(400,'Malformed JSON.')}
}

export function createDesk(file:string) {
  const repo = desk(file)
  const server=createServer(async (req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
    function json(status:number,data:unknown) {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(data))
    }
    try {
      const host=req.headers.host??''
      if (!/^(localhost|127[.]0[.]0[.]1)(:[0-9]+)?$/.test(host) ||
        (req.headers.origin && req.headers.origin!=='http://'+host))
        throw new Fault(403,'Open the local demonstration directly.')
      const url=new URL(req.url??'/','http://'+host)
      const route=url.pathname
      if (req.method==='GET' && assets.has(route)) {
        const [fileName,mime]=assets.get(route)!
        const content=readFileSync(new URL('./reference/public/'+fileName,import.meta.url))
        res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'})
        return res.end(content)
      }
      if(req.method==='GET' && route==='/api/v1/review'){
        const s=url.searchParams.get('discountBps')
        if(s!==null && (!/^\d{1,4}$/.test(s)||url.searchParams.getAll('discountBps').length!==1))
          throw new Fault(400,'Invalid discount.')
        return json(200,repo.review(s===null?undefined:Number(s)))
      }
      if(req.method==='POST' && route==='/api/v1/actions') {
        return json(200,repo.apply(String(req.headers['x-demo-role']??''),await parseBody(req)))
      }
      throw new Fault(404,'Unknown route.')
    } catch(e) {
      if(e instanceof Fault) return json(e.status,{error:e.message})
      console.error(e instanceof Error?e.message:'Unknown failure')
      return json(500,{error:'Unable to complete review.'})
    }
  })
  server.once('close',repo.close)
  return server
}

if (process.argv[1] && fileURLToPath(import.meta.url)===resolve(process.argv[1])) {
  const port=Number(process.env.PORT??3417)
  if (!Number.isInteger(port)||port<1||port>65535) throw new Error('Invalid PORT')
  mkdirSync('.data',{recursive:true})
  const server=createDesk('.data/review.sqlite')
  server.listen(port,'127.0.0.1',()=>console.log('Forecast Desk  http://127.0.0.1:'+port+'  •  synthetic local demo only'))
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close())
}
