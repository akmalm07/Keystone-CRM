/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['class'],
  content: [
    './index.html',
    './src/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        // Keystone palette, matched to the public front page:
        // white surfaces, ink (near-black) text and buttons, navy blue, and orange accents.
        ink: {
          DEFAULT: '#172033',
          soft: '#2c3a52',
        },
        navy: {
          DEFAULT: '#17283b',
          700: '#20384f',
          line: '#263d54',
          50: '#e7edf2',
        },
        brand: {
          DEFAULT: '#c77c26',
          light: '#f2b563',
          dark: '#9a5a19',
          50: '#fdf6ec',
          100: '#f9e7cf',
          200: '#f0d2a8',
        },
        paper: '#f7f8fa',
        border: '#e5e7eb',
        input: '#e5e7eb',
        ring: '#c77c26',
        background: '#ffffff',
        foreground: '#172033',
        primary: {
          DEFAULT: '#172033',
          foreground: '#ffffff',
        },
        secondary: {
          DEFAULT: '#f9fafb',
          foreground: '#172033',
        },
        muted: {
          DEFAULT: '#f9fafb',
          foreground: '#94a3b8',
        },
        accent: {
          DEFAULT: '#fdf6ec',
          foreground: '#9a5a19',
        },
        card: {
          DEFAULT: '#ffffff',
          foreground: '#172033',
        },
        destructive: {
          DEFAULT: '#ef4444',
          foreground: '#ffffff',
        },
      },
      borderRadius: {
        lg: '10px',
        md: '8px',
        sm: '6px',
      },
      fontFamily: {
        sans: ['"DM Sans"', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 3px 0 rgba(0,0,0,0.06), 0 1px 2px -1px rgba(0,0,0,0.04)',
        dropdown: '0 4px 16px 0 rgba(0,0,0,0.08)',
      },
    },
  },
  plugins: [],
}
