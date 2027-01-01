-- Mantém os restaurantes existentes como estavam até o administrador configurar a pausa.
ALTER TABLE "Restaurant"
ADD COLUMN "ordersPaused" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "closedWeekdays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

ALTER TABLE "Restaurant"
ADD CONSTRAINT "Restaurant_closedWeekdays_valid"
CHECK (
  cardinality("closedWeekdays") <= 7
  AND array_position("closedWeekdays", NULL) IS NULL
  AND "closedWeekdays" <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::INTEGER[]
);
