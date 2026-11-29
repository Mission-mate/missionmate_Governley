// Same design as the website, scanning the admin panel and the shared UI components.
const path = require('node:path');
const base = require('../tailwind.config.js');

module.exports = {
  ...base,
  content: [
    path.join(__dirname, 'index.html'),
    path.join(__dirname, 'src/**/*.{js,jsx}'),
    path.join(__dirname, '../src/components/ui/**/*.{js,jsx}'),
  ],
};
