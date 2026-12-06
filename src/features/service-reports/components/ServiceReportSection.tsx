import { StyleSheet, View } from 'react-native'
import { Plus as PlusIcon } from 'lucide-react-native'
import { ChevronForwardIcon } from '@/components/ui/DirectionalIcon'
import useTheme from '@/contexts/theme'
import usePublisher from '@/hooks/usePublisher'
import useLocalDay from '@/hooks/useLocalDay'
import Card from '@/components/ui/Card'
import Button from '@/components/ui/Button'
import LucideIcon from '@/components/ui/LucideIcon'
import Text from '@/components/ui/MyText'
import moment from 'moment'
import i18n from '@/lib/locales'
import HourEntryCard from '@/features/service-reports/components/HourEntryCard'
import ServiceReportTimeOverlay from '@/features/service-reports/components/ServiceReportTimeOverlay'
import PublisherCheckBoxCard from '@/features/service-reports/components/PublisherCheckBoxCard'
import StudiesCard from '@/features/service-reports/components/StudiesCard'
import ServiceReportStudiesOverlay from '@/features/service-reports/components/ServiceReportStudiesOverlay'
import AuxiliaryMonthRow from '@/features/service-reports/components/AuxiliaryMonthRow'
import { useNavigation } from '@react-navigation/native'
import { RootStackNavigation } from '@/types/rootStack'
import HomeSectionMenu from '@/components/HomeSectionMenu'
import useMonthReportExport from '@/features/service-reports/hooks/useMonthReportExport'
import useReportSentState from '@/features/service-reports/hooks/useReportSentState'
import ReportSentLabel from '@/features/service-reports/components/ReportSentLabel'
import useDueReportMonth from '@/features/service-reports/hooks/useDueReportMonth'
import DueReportRow from '@/features/service-reports/components/DueReportRow'

const ServiceReportSection = () => {
  const theme = useTheme()
  const { entryMode, showsTimeEntry } = usePublisher()
  const navigation = useNavigation<RootStackNavigation>()

  const today = moment(useLocalDay(), 'YYYY-MM-DD')
  const month = today.month()
  const year = today.year()

  const { reportMenuItems } = useMonthReportExport()
  const { label: sentLabel } = useReportSentState(month, year)

  const due = useDueReportMonth()

  const viewReport = () =>
    navigation.navigate('ServiceReportView', { month, year })
  const viewDueReport = () =>
    navigation.navigate('ServiceReportView', {
      month: due.month,
      year: due.year,
    })
  const addTime = () => navigation.navigate('Add Time')

  return (
    <Card
      style={{
        paddingHorizontal: 0,
        paddingVertical: 0,
        gap: 0,
        overflow: 'hidden',
      }}
    >
      {}
      <HomeSectionMenu
        accessibilityLabel={i18n.t('viewReport')}
        onPress={viewReport}
        actions={[
          [
            {
              id: 'view_report',
              title: i18n.t('viewReport'),
              systemImage: 'doc.text',
              onPress: viewReport,
            },
            ...(due.isPreviousMonth ? [] : reportMenuItems(month, year)),
          ],
          due.isPreviousMonth && [
            {
              id: 'view_due_report',
              title: i18n.t('submitMonthsReport', {
                month: moment({ year: due.year, month: due.month }).format(
                  'MMMM'
                ),
              }),
              systemImage: 'paperplane',
              onPress: viewDueReport,
            },
            ...reportMenuItems(due.month, due.year),
          ],
          showsTimeEntry && [
            {
              id: 'add_time',
              title: i18n.t('addTime'),
              systemImage: 'plus',
              onPress: addTime,
            },
          ],
        ]}
      >
        <View
          style={{
            minHeight: 56,
            paddingHorizontal: 20,
            paddingTop: 18,
            paddingBottom: 12,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <View style={{ flex: 1 }}>
            <Text
              style={{
                fontSize: theme.fontSize('lg'),
                fontFamily: theme.fonts.semiBold,
              }}
            >
              {i18n.t('serviceReport')}
            </Text>
            <Text
              style={{
                color: theme.colors.textAlt,
                fontSize: theme.fontSize('sm'),
              }}
            >
              {today.format('MMMM')}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {sentLabel !== null && <ReportSentLabel label={sentLabel} />}
            <LucideIcon
              icon={ChevronForwardIcon}
              size={16}
              color={theme.colors.textAlt}
            />
          </View>
        </View>
      </HomeSectionMenu>

      {due.isPreviousMonth ? (
        <DueReportRow month={due.month} year={due.year} />
      ) : null}

      <View
        style={{
          gap: 18,
          padding: 20,
          paddingTop: 16,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: theme.colors.border,
        }}
      >
        <View
          style={{
            flexDirection: 'row',
            gap: 18,
            alignItems: 'stretch',
          }}
        >
          {entryMode === 'checkbox' ? (
            <View style={{ flex: 2 }}>
              <PublisherCheckBoxCard />
            </View>
          ) : (
            <ServiceReportTimeOverlay containerStyle={{ flex: 2 }}>
              <HourEntryCard />
            </ServiceReportTimeOverlay>
          )}
          <ServiceReportStudiesOverlay
            containerStyle={{
              flex: 1,
              paddingStart: 18,
              borderStartWidth: StyleSheet.hairlineWidth,
              borderStartColor: theme.colors.border,
            }}
          >
            <StudiesCard />
          </ServiceReportStudiesOverlay>
        </View>

        {showsTimeEntry ? (
          <Button
            variant='glass'
            glassTint={theme.colors.accent}
            accessibilityLabel={i18n.t('addTime')}
            onPress={addTime}
            testID='home-add-time'
            style={{
              width: '100%',
              minHeight: 48,
              paddingVertical: 13,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              backgroundColor: theme.colors.accent,
              borderRadius: 999,
            }}
          >
            <LucideIcon
              icon={PlusIcon}
              size={18}
              color={theme.colors.textInverse}
            />
            <Text
              style={{
                color: theme.colors.textInverse,
                fontFamily: theme.fonts.semiBold,
                fontSize: theme.fontSize('md'),
              }}
            >
              {i18n.t('addTime')}
            </Text>
          </Button>
        ) : null}
        <AuxiliaryMonthRow source='home' statusOnly />
      </View>
    </Card>
  )
}

export default ServiceReportSection
