import React from 'react';
import ThemeSection from './appearance/ThemeSection';

export default function Appearance() {
  return (
    <div>
      {/* Header */}
      <h1 className="text-3xl font-bold text-foreground mb-1">Appearance</h1>
      <p className="text-sm text-muted-foreground mb-6">
        Manage how your workspace looks.
      </p>

      <ThemeSection />
    </div>
  );
}
