import type { NextApiHandler } from 'next'
import { observe } from '../../server/observe'

const live:NextApiHandler = (req,res) => observe(res,'live',async ()=>{
  res.status(req.method==='GET' || req.method==='HEAD' ? 200 : 405).end()
})
export default live
