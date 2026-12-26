import { randomBytes } from 'node:crypto'
import Document, { Head, Html, Main, NextScript, type DocumentContext } from 'next/document'

export default class WorkspaceDocument extends Document<{ nonce?: string }> {
  static async getInitialProps(ctx: DocumentContext) {
    const props = await Document.getInitialProps(ctx)
    if (!ctx.res || ctx.pathname !== '/w/[...path]') return props
    // Turbopack queues the page bootstrap inline. Authorize just this response's
    // scripts, not arbitrary inline code or a nonce supplied by a caller.
    const nonce = randomBytes(24).toString('base64')
    const policy = ctx.res.getHeader('Content-Security-Policy')
    if (!policy) throw new Error('Missing workspace security policy')
    ctx.res.setHeader('Content-Security-Policy', `${policy}; script-src 'self' 'nonce-${nonce}'`)
    return { ...props, nonce }
  }

  render() {
    return <Html lang="en"><Head nonce={this.props.nonce} />
      <body><Main /><NextScript nonce={this.props.nonce} /></body>
    </Html>
  }
}
