import React from 'react';
import { cn } from '../utils';

/**
 * Shared visual wrapper for the ChatInput.
 *
 * Both the Hub (empty-chat landing) and the BaseChat (active session)
 * present ChatInput as a floating sheet on the canvas. The sheet is defined
 * by its surface tone and a soft shadow rather than an outline, so the
 * composer reads as paper resting on the page; focus deepens the shadow
 * instead of drawing a focus border.
 */
export const ChatInputCard: React.FC<{
  className?: string;
  children: React.ReactNode;
}> = ({ className, children }) => (
  <div
    className={cn(
      'composer-sheet overflow-hidden rounded-[22px]',
      className
    )}
  >
    {children}
  </div>
);
