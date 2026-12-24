/** zipcodes (npm) has no types: only what dealer-distance.ts uses */
declare module 'zipcodes' {
  interface Place {
    zip: string;
    latitude: number;
    longitude: number;
    city: string;
    state: string;
  }
  const zipcodes: {
    lookup(zip: string): Place | undefined;
    lookupByName(city: string, state: string): Place[];
    states: { normalize(state: string): string | undefined };
  };
  export default zipcodes;
}
