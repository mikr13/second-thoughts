import { HeadContent, Outlet, Scripts, createRootRoute } from '@tanstack/react-router'
import { MotionConfig } from 'motion/react'
import type { ReactNode } from 'react'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { name: 'theme-color', content: '#f9f8f2' },
      { name: 'robots', content: 'noindex,nofollow' },
      { title: 'Second Thoughts · Return windows' },
    ],
    links: [{ rel: 'icon', href: '/mark.svg', type: 'image/svg+xml' }],
  }),
  component: () => (
    <MotionConfig reducedMotion="user">
      <Outlet />
    </MotionConfig>
  ),
  shellComponent: Shell,
})

function Shell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <noscript>Enable JavaScript to check your return windows.</noscript>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
