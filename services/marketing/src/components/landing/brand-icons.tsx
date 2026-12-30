import * as React from 'react'

type IconProps = React.SVGProps<SVGSVGElement>

export const GithubIcon = (props: IconProps) => (
  <svg viewBox='0 0 24 24' fill='currentColor' aria-hidden='true' {...props}>
    <path d='M12 .5C5.37.5 0 5.78 0 12.29c0 5.21 3.44 9.63 8.21 11.19.6.11.82-.25.82-.56 0-.28-.01-1.02-.02-2-3.34.71-4.04-1.58-4.04-1.58-.55-1.36-1.33-1.73-1.33-1.73-1.09-.73.08-.71.08-.71 1.2.08 1.84 1.22 1.84 1.22 1.07 1.8 2.81 1.28 3.5.98.11-.76.42-1.28.76-1.58-2.67-.3-5.47-1.31-5.47-5.83 0-1.29.47-2.34 1.23-3.17-.12-.3-.53-1.52.12-3.16 0 0 1-.32 3.3 1.21a11.6 11.6 0 0 1 6 0c2.3-1.53 3.3-1.21 3.3-1.21.65 1.64.24 2.86.12 3.16.77.83 1.23 1.88 1.23 3.17 0 4.53-2.81 5.52-5.49 5.81.43.37.81 1.1.81 2.22 0 1.6-.01 2.89-.01 3.28 0 .31.21.68.83.56A12.02 12.02 0 0 0 24 12.29C24 5.78 18.63.5 12 .5Z' />
  </svg>
)

export const AndroidIcon = (props: IconProps) => (
  <svg viewBox='0 0 32 20' fill='currentColor' aria-hidden='true' {...props}>
    <path
      d='M8 7 5 2m19 5 3-5'
      stroke='currentColor'
      strokeWidth='1.6'
      strokeLinecap='round'
    />
    <path
      fillRule='evenodd'
      d='M1 18a15 14 0 0 1 30 0H1Zm8-5a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0Zm11.2 0a1.4 1.4 0 1 0 2.8 0 1.4 1.4 0 1 0-2.8 0Z'
    />
  </svg>
)
