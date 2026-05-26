import envConfig from '@/config'
import { DishStatus } from '@/constants/type'
import prisma from '@/database'
import { Cron } from 'croner'

const resetDishQuantityDailyJob = () => {
  Cron(
    '0 0 * * *',
    {
      timezone: envConfig.SERVER_TIMEZONE
    },
    async () => {
      try {
        const dishes = await prisma.dish.findMany({
          select: {
            id: true,
            status: true,
            defaultQuantity: true
          }
        })

        await prisma.$transaction(
          dishes.map((dish) =>
            prisma.dish.update({
              where: {
                id: dish.id
              },
              data: {
                quantity: dish.defaultQuantity,
                ...(dish.status === DishStatus.Hidden
                  ? {}
                  : {
                      status: DishStatus.Available
                    })
              }
            })
          )
        )
      } catch (error) {
        console.error(error)
      }
    }
  )
}

export default resetDishQuantityDailyJob
