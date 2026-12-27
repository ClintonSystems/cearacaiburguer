import { ConsumptionMethod } from "@prisma/client";
import Image from "next/image";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
interface ConsumptionMethorOptionProps {
  imageUrl: string;
  imageAlt: string;
  buttonText: string;
  option: ConsumptionMethod;
  slug: string;
}

const ConsumptionMethodOption = ({
  imageAlt,
  imageUrl,
  buttonText,
  option,
  slug,
}: ConsumptionMethorOptionProps) => {
  return (
    <Card className="border-[#fdd77c]/30 bg-[#fff8ea] shadow-md">
      <CardContent className="flex flex-col items-center gap-5 px-3 py-6 sm:p-6">
        {" "}
        <div className="relative h-[80px] w-[80px]">
          <Image src={imageUrl} fill alt={imageAlt} />
        </div>
        <Button
          variant={"secondary"}
          className="h-auto w-full whitespace-normal rounded-full bg-[#82bd5b] py-3 font-semibold text-[#24150f] hover:bg-[#98cf72]"
          asChild
        >
          <Link href={`/${slug}/menu?consumptionMethod=${option}`}>
            {buttonText}
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
};

export default ConsumptionMethodOption;
