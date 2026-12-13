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
        // Mineral-blue ink and waterways on warm atlas paper.
        ink: {
          DEFAULT: '#172e41',
          soft: '#25475e',
        },
        navy: {
          DEFAULT: '#193e55',
          700: '#28546b',
          line: '#31536a',
          50: '#e6edf0',
        },
        brand: {
          DEFAULT: '#336784',
          light: '#a9d6e5',
          dark: '#285670',
          50: '#eef4f5',
          100: '#dcecf1',
          200: '#a9c8d5',
        },
        paper: '#f6f3eb',
        border: '#d9e0df',
        input: '#d9e0df',
        ring: '#336784',
        background: '#ffffff',
        foreground: '#172e41',
        primary: {
          DEFAULT: '#172e41',
          foreground: '#ffffff',
        },
        secondary: {
          DEFAULT: '#f7f5ef',
          foreground: '#172e41',
        },
        muted: {
          DEFAULT: '#f7f5ef',
          foreground: '#596e79',
        },
        accent: {
          DEFAULT: '#eef4f5',
          foreground: '#285670',
        },
        card: {
          DEFAULT: '#ffffff',
          foreground: '#172e41',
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
