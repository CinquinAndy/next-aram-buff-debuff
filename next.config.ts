import type { NextConfig } from 'next'

const isDev = process.env.NODE_ENV === 'development'

// No nonce: the pages are plain server renders with Next's own inline scripts, and everything
// the page loads (scripts, styles, fonts, champion images, /api/refresh/info) comes from this site.
const contentSecurityPolicy = [
	"default-src 'self'",
	`script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' blob: data:",
	"font-src 'self'",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'none'",
].join('; ')

const securityHeaders = [
	{ key: 'Content-Security-Policy', value: contentSecurityPolicy },
	{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
	{ key: 'X-Content-Type-Options', value: 'nosniff' },
	{ key: 'X-Frame-Options', value: 'DENY' },
	{ key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
	{ key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()' },
]

const nextConfig: NextConfig = {
	// Do not announce the framework in every response
	poweredByHeader: false,
	turbopack: {
		root: __dirname,
	},
	async headers() {
		return [{ source: '/(.*)', headers: securityHeaders }]
	},
}

export default nextConfig
