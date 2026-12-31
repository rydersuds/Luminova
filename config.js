// Studio settings used by the booking system and price list. Edit these to match how the studio runs.
module.exports = {
  timezone: 'America/Edmonton',

  // Booking emails, built in: new bookings are emailed to `to`, sent through Brevo from `sender`
  // (which must be a verified sender in Brevo). Clients' confirmations come from the same sender,
  // and their replies go to `to`. The Brevo API key is not kept here (this code is public): set
  // BREVO_API_KEY in GoDaddy's app settings, or paste it once in the admin's Emails tab.
  bookingEmail: { to: 'FelixEtin@gmail.com', sender: 'appointments@massagecalgary.ca' },

  // Shown in the confirmation email clients get after booking.
  studio: { name: 'Massage Fenix', address: '70 Elgin Meadows Way SE, Calgary, AB', phone: '403-714-9481' },

  // Google Tag Manager container (GTM-XXXXXXX) and Google Analytics 4 Measurement ID (G-XXXXXXXXXX).
  // Both are only added to the public website, never to the staff pages. Use '' to turn one off.
  // GOOGLE_TAG_ID / GA_MEASUREMENT_ID settings in GoDaddy (or settings.env) take priority over these.
  // Analytics is loaded directly here, so don't also add a Google tag for the G- ID inside
  // Tag Manager, or every visit would be counted twice.
  googleTagId: 'GTM-PF22RTKB',
  googleAnalyticsId: 'G-JFY02K6WZ1',

  // Opening hours by weekday (0 = Sunday). Use null for a closed day.
  hours: {
    0: ['09:30', '17:00'],
    1: ['09:00', '20:00'],
    2: ['09:00', '20:00'],
    3: ['09:00', '20:00'],
    4: ['09:00', '20:00'],
    5: ['09:00', '20:00'],
    6: ['09:30', '17:00'],
  },

  slotStepMinutes: 30,    // how often start times are offered
  bufferMinutes: 15,      // gap kept between appointments for turnover
  minNoticeMinutes: 120,  // earliest a same-day booking can start from now
  maxDaysAhead: 60,       // how far ahead clients can book

  currency: 'CAD',

  // Services with price (dollars) per session length in minutes. Only listed lengths can be booked.
  services: [
    { id: 'therapeutic', name: 'Therapeutic massage', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'relaxation', name: 'Swedish (Relaxation) Massage', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'pregnancy', name: 'Pregnancy massage', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'deep-tissue', name: 'Deep tissue massage', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'sport', name: 'Sport massage', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'anti-cellulite', name: 'Anti-cellulite massage', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'aromatherapy', name: 'Aromatherapy massage', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'cupping', name: 'Cupping (vacuum)', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'reflexology', name: 'Reflexology', prices: { 30: 60, 45: 80, 60: 120, 90: 180 } },
    { id: 'stone', name: 'Hot & cold stone', prices: { 60: 140, 90: 200 } },
    { id: 'bamboo', name: 'Bamboo massage', prices: { 30: 60, 60: 120, 90: 180 } },
  ],

  // New clients' first visit: a 60-minute massage for $80, any type except hot & cold stone.
  // Ticking "first visit" with another length or hot & cold stone gives the regular price.
  firstVisitOffer: { price: 80, duration: 60, excludes: ['stone'] },
};

// Derive the bookable session lengths from the price list.
for (const s of module.exports.services) {
  s.durations = Object.keys(s.prices).map(Number).sort((a, b) => a - b);
}
