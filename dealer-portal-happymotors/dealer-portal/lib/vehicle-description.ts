/**
 * The description written automatically in Add / Edit vehicle from the details filled in above it, in the
 * dealership's format (lib/listing-description.ts, the same writer the backend uses for CarGurus):
 *
 *   2014 TOYOTA COROLLA LE PLUS <short factual sentences> Come check it out before it's gone. We have a $199 processing fee.
 *
 *   197k miles White $6500 2T1BURHE3EC110183
 *
 * The fee is the vehicle's own processing fee, else the Default processing fee from Business details; the price is
 * the original price (never with the fee). The dealer can change the text freely; once they type in it, it is theirs.
 * (Facebook Marketplace uses its own rotating templates; they are never used here.)
 */
import { listingDescription, type ListingDealer } from './listing-description';

type V = Record<string, any>;

export function autoDescription(v: V, features: string[] = [], safety: string[] = [], dealer: ListingDealer = {}, notes = ''): string {
  if (!String(v.make ?? '').trim() && !String(v.model ?? '').trim()) return '';
  return listingDescription(
    {
      year: v.year,
      make: v.make,
      model: v.model,
      trim: v.trim,
      exteriorColor: v.exteriorColor,
      engine: v.engine,
      transmission: v.transmission,
      drivetrain: v.drivetrain,
      mileage: v.mileage,
      price: v.price,
      vin: v.vin,
      processingFee: v.processingFee,
      owners: v.owners,
      accidents: v.accidents,
      features,
      safetyFeatures: safety,
      notes,
    },
    dealer,
  );
}
