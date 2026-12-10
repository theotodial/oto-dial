/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      // Otodial v3 design tokens (shared with the Android app's "Otodial" theme)
      colors: {
        // Dark surfaces share the Android night palette (bg / card / card-alt / stroke).
        slate: {
          700: '#242945',
          800: '#12152A',
          900: '#090B16',
        },
        oto: {
          bg: '#F4F5FB',
          'bg-alt': '#ECEEF8',
          card: '#FFFFFF',
          'card-alt': '#F1F2FA',
          stroke: '#E3E6F1',
          ink: '#0F1124',
          soft: '#474D66',
          muted: '#8A90A8',
          brand: '#4F46E5',
          'brand-soft': '#EDECFF',
          'night-bg': '#090B16',
          'night-bg-alt': '#0E1122',
          'night-card': '#12152A',
          'night-card-alt': '#181C35',
          'night-stroke': '#242945',
          'night-ink': '#F1F2FA',
          'night-soft': '#B9BED6',
          'night-muted': '#7D839E',
          'night-brand': '#8C86FF',
          'night-brand-soft': '#1F1C48',
        },
      },
    },
  },
  plugins: [],
}

